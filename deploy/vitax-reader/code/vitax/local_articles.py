"""Read an explicit private article mirror; never load config or publish it."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
from html import escape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import markdown

from .body_quality import reader_prose, clean_display_body, is_navigation_shell, value_filter_clause
from .knowledge import KnowledgeError, KnowledgeNotFound


TABLES = {"wechat": ("articles", "scanned_at"), "rss": ("rss_articles", "fetched_at")}
# Processing state the reader shows next to the original body. Mirrors exported
# before these columns existed read NULL (an older Layer 2 verdict, see
# body_quality); the reason text is never invented.
STATUS_FIELDS = ("body_scraped_at", "layer1_verdict", "layer1_reason", "layer1_at", "layer2_verdict", "layer2_prompt_version", "layer2_reason", "layer2_at")
SUMMARY_FIELDS = ("source", "record_id", "title", "title_translated", "source_url", "lang", "captured_at", "body_available", "translation_available", "rewrite_available", *STATUS_FIELDS, "published_at", "translated_lang")
SUMMARY = ",".join(SUMMARY_FIELDS)
SEARCH_FIELDS = ("title", "title_translated", "body", "body_translated", "body_rewritten")
# Reader scope: ``ai`` is the default automatic-pass view, ``all`` is 全部采集.
SCOPES = ("ai", "all")
# Reader language preference for the default draft and the list excerpt. 整理稿
# keeps its source language, so both tables only ever carry zh or en.
LANGS = ("zh", "en")


@lru_cache(maxsize=1)
def _language_detector():
    try:
        from langdetect import DetectorFactory, PROFILES_DIRECTORY
    except ImportError:
        return None

    factory = DetectorFactory()
    factory.load_profile(PROFILES_DIRECTORY)
    factory.seed = 0
    return factory


@lru_cache(maxsize=256)
def _detect_reader_language(sample):
    text = reader_prose(sample)
    text = re.sub(r'<[^>]*>|https?://\S+|(?m:^\s*(?:def|class|import|from|const|let|var|function|return)\b.*$)', ' ', text)
    if sum(char.isalpha() for char in text) < 20:
        return None
    factory = _language_detector()
    if factory is None:
        return None
    from langdetect import LangDetectException

    detector = factory.create()
    detector.append(text)
    try:
        candidates = detector.get_probabilities()
    except LangDetectException:
        return None
    # Chinese prose dense with English interface names can lose every vote below, so the
    # decisive script ratio decides it first; other languages stay unknown.
    if candidates and candidates[0].lang == 'en' and len(re.findall(r'[一-鿿]', text)) > len(re.findall(r"[A-Za-z]+(?:['’-][A-Za-z]+)*", text)):
        return 'zh'
    if not candidates or candidates[0].prob < 0.95 or candidates[0].lang not in ('en', 'zh-cn'):
        return None
    # English API names and code can outweigh Chinese prose in the sample.
    if candidates[0].lang == 'en' and re.search(r'[一-鿿]', text):
        return None
    return 'zh' if candidates[0].lang == 'zh-cn' else 'en'


def _reader_source_language(stored, body):
    """Fill missing metadata from confident prose only; keep recorded languages."""
    if stored and stored.strip().lower() not in ('', 'unknown'):
        return stored
    return _detect_reader_language(reader_prose(body)[:2048]) or stored

# Display rendering reuses Python Markdown, then keeps only a safe HTML subset.
# Markdown conversion alone is not sanitization (a raw <script> passes through),
# so every tag and URL scheme is re-checked before the page may inject it.
MD_EXTENSIONS = ["fenced_code", "codehilite", "tables", "nl2br"]
_BARE_URL = re.compile(r"https?://[^\s<>\"']+", re.I)
# A captured or translated draft can lose the newlines of a bullet list, so a
# whole list arrives as one long " - "-separated line; markdown then renders it
# as a single giant heading.
_FLAT_ITEM = re.compile(r"[ \t]+-[ \t]+")
# Verbatim regions are never unflattened: real code keeps its exact bytes.
_FENCE_LINE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_CODE_OPEN = re.compile(r"<(?:pre|code)\b[^>]*>", re.I)
_CODE_CLOSE = re.compile(r"</(?:pre|code)>", re.I)
_CODE_INDENT = ("\t", "    ")
# Legacy 整理稿 / final_content bodies hardcode the old local image server; the
# reader resolves them under the optional /static/img mount instead.
IMAGE_SERVER_REWRITE = re.compile(r"http://localhost:8765/")
_ANY_SCHEME = re.compile(r"^[a-z][a-z0-9+.\-]*:", re.I)
_BAD_SCHEME = re.compile(r"^(?:javascript|data|vbscript|file|blob|jar):", re.I)
_ALLOWED_SCHEMES = ("http://", "https://", "mailto:")
_ALLOWED_TAGS = frozenset({"p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "span", "div", "strong", "em", "b", "i", "del", "ins", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "a", "img", "figure", "figcaption", "sup", "sub"})
_VOID_TAGS = frozenset({"br", "hr", "img"})
_DROP_CONTENT = frozenset({"script", "style"})
_GLOBAL_ATTRS = frozenset({"class", "id"})
_TAG_ATTRS = {
    "a": frozenset({"href", "title"}),
    "img": frozenset({"src", "alt", "title", "loading"}),
    "th": frozenset({"colspan", "rowspan", "align"}),
    "td": frozenset({"colspan", "rowspan", "align"}),
}


def _safe_url(value):
    """Return ``value`` only when its scheme is http(s)/mailto or it is relative."""
    if not isinstance(value, str) or not value.strip():
        return None
    stripped = value.strip()
    probe = re.sub(r"[\x00-\x20]+", "", stripped).lower()
    if _BAD_SCHEME.match(probe):
        return None
    if _ANY_SCHEME.match(probe) and not probe.startswith(_ALLOWED_SCHEMES):
        return None
    return stripped


def _trim_url(url):
    url = url.rstrip(".,;:!?、，。；：！？\"'")
    for closer, opener in ((")", "("), ("】", "【"), ("）", "（"), ("]", "["), ("}", "{")):
        while url.endswith(closer) and url.count(closer) > url.count(opener):
            url = url[:-1]
    return url


def _autolink(text):
    out, last = [], 0
    for match in _BARE_URL.finditer(text):
        out.append(escape(text[last:match.start()], quote=False))
        url = _trim_url(match.group(0))
        trailing = match.group(0)[len(url):]
        safe = _safe_url(url)
        if safe is None:
            out.append(escape(url, quote=False))
        else:
            out.append(f'<a href="{escape(safe, quote=True)}" target="_blank" rel="noopener noreferrer">{escape(url, quote=False)}</a>')
        out.append(escape(trailing, quote=False))
        last = match.end()
    out.append(escape(text[last:], quote=False))
    return "".join(out)


class _SafeHTML(HTMLParser):
    """Rebuild markdown output with an allowlist; drop scripts and unsafe URLs."""

    def __init__(self, source_url=None):
        super().__init__(convert_charrefs=True)
        self.source_url = None
        if source_url and _safe_url(source_url):
            try:
                parsed = urlsplit(source_url)
                if parsed.scheme in {"http", "https"} and parsed.hostname:
                    self.source_url = source_url
            except ValueError:
                pass
        self.out: list[str] = []
        self._open: list[str] = []
        self._dropping = 0
        self._literal = 0

    def _attrs(self, tag, attrs):
        allowed = _GLOBAL_ATTRS | _TAG_ATTRS.get(tag, frozenset())
        rendered = []
        for name, value in attrs:
            name = name.lower()
            if value is None or name not in allowed:
                continue
            if name in {"href", "src"}:
                value = _safe_url(value)
                if value is None:
                    return None
                # Wiki entries have no external base URL; these are VitaX's own reading routes.
                internal = name == "href" and self.source_url is None and re.fullmatch(
                    r"/(?:digest/[a-z][a-z0-9-]*/|library/(?:rss|wechat)/[1-9][0-9]*)", value
                )
                if not internal and not value.startswith(("/static/img/", "#")) and not _ANY_SCHEME.match(value):
                    if self.source_url is None:
                        return None
                    value = urljoin(self.source_url, value)
                    if _safe_url(value) is None:
                        return None
            rendered.append(f' {name}="{escape(value, quote=True)}"')
        if tag == "a" and not any(part.startswith(" href=") for part in rendered):
            return None
        return "".join(rendered)

    def _emit(self, tag, attrs, void):
        tag = tag.lower()
        if tag in _DROP_CONTENT:
            self._dropping += 1
            return
        if self._dropping or tag not in _ALLOWED_TAGS:
            return
        rendered = self._attrs(tag, attrs)
        if rendered is None:
            return
        if void or tag in _VOID_TAGS:
            self.out.append(f"<{tag}{rendered} />")
            return
        self._open.append(tag)
        if tag in {"pre", "code", "a"}:
            self._literal += 1
        self.out.append(f"<{tag}{rendered}>")

    def handle_starttag(self, tag, attrs):
        self._emit(tag, attrs, False)

    def handle_startendtag(self, tag, attrs):
        self._emit(tag, attrs, True)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in _DROP_CONTENT:
            self._dropping = max(0, self._dropping - 1)
            return
        if self._dropping or tag not in _ALLOWED_TAGS or tag in _VOID_TAGS:
            return
        while tag in self._open:
            top = self._open.pop()
            if top in {"pre", "code", "a"}:
                self._literal = max(0, self._literal - 1)
            self.out.append(f"</{top}>")
            if top == tag:
                break

    def handle_data(self, data):
        if self._dropping or not data:
            return
        self.out.append(escape(data, quote=False) if self._literal else _autolink(data))

    def close(self):
        super().close()
        while self._open:
            self.out.append(f"</{self._open.pop()}>")


def _unflatten_bullet_line(text):
    """Restore the line breaks of a compressed bullet list.

    Only a line with three or more " - " separators is touched. Prose that
    merely uses a spaced hyphen ("here - as usual") carries one or two, so it
    keeps its own layout. The blank line matters: without it the items would
    continue the preceding paragraph. Fenced, indented and HTML code blocks are
    skipped whole, so no literal code text is ever rewritten.

    shortcut: a compressed list of one or two items still reads as one
    paragraph, upgrade if such drafts turn up in the mirror.
    """
    lines, fence, raw = [], None, 0
    for line in text.splitlines():
        if fence is not None:
            lines.append(line)
            if line.strip().startswith(fence):
                fence = None
            continue
        if raw:
            lines.append(line)
            raw += len(_CODE_OPEN.findall(line)) - len(_CODE_CLOSE.findall(line))
            continue
        opener = _FENCE_LINE.match(line)
        if opener:
            fence = opener.group(1)
            lines.append(line)
            continue
        opened, closed = len(_CODE_OPEN.findall(line)), len(_CODE_CLOSE.findall(line))
        # Any line touching a code tag, or indented, is literal: keep it and stay
        # in raw mode while a tag is still open.
        if opened or closed or line.startswith(_CODE_INDENT):
            raw = max(opened - closed, 0)
            lines.append(line)
            continue
        items = _FLAT_ITEM.split(line)
        if len(items) >= 4:
            lines.extend((items[0], ""))
            lines.extend(f"- {item.strip()}" for item in items[1:])
        else:
            lines.append(line)
    return "\n".join(lines)


def _image_safe_unflatten(text):
    """Keep Markdown image labels out of list expansion; normalize their line breaks."""
    from markdown.inlinepatterns import ImageInlineProcessor, IMAGE_LINK_RE
    from .body_quality import _LITERAL

    md = markdown.Markdown()
    md.convert("initialize inline parsing")
    processor = ImageInlineProcessor(IMAGE_LINK_RE, md)
    protected = []
    # Code stays verbatim, including literal Markdown examples.
    spans = [(match.start(), match.end(), match.group()) for match in _LITERAL.finditer(text)]
    for match in re.finditer(IMAGE_LINK_RE, text):
        if any(start <= match.start() < end for start, end, _ in spans):
            continue
        alt, label_end, handled = processor.getText(text, match.end())
        if not handled:
            continue
        _src, _title, end, handled = processor.getLink(text, label_end)
        if handled:
            image = text[match.start():match.end()] + ' '.join(alt.split()) + text[label_end - 1:end]
            spans.append((match.start(), end, image))
    cursor, parts = 0, []
    for start, end, value in sorted(spans):
        if start < cursor:
            continue
        parts.append(text[cursor:start])
        token = f'\x02VITAXIMAGE{len(protected)}\x03'
        protected.append((token, value))
        parts.append(token)
        cursor = end
    parts.append(text[cursor:])
    rendered = _unflatten_bullet_line(''.join(parts))
    for token, value in protected:
        rendered = rendered.replace(token, value)
    return rendered


def render_body(text, source_url=None):
    """Render mirror markdown to safe HTML, or ``None`` when there is no body.

    The rendered copy is the one a reader sees, so the injected WeChat reading UI and a
    known trailing promotion are removed here; the stored body and the source packet the
    producer hashes keep their exact bytes.
    """
    if not isinstance(text, str) or not text.strip():
        return None
    text = _image_safe_unflatten(IMAGE_SERVER_REWRITE.sub("/static/img/", clean_display_body(text)))
    parser = _SafeHTML(source_url)
    parser.feed(markdown.markdown(text, extensions=MD_EXTENSIONS))
    parser.close()
    return "".join(parser.out)


def parse_time(value, *, require_zone=False):
    """Parse an ISO-8601 or RFC-2822 timestamp to epoch seconds.

    SQLite cannot compare the mixed feed formats by string, so ordering uses this
    key. ``None`` means the time is genuinely unknown and must not be invented.
    A naive timestamp is read as UTC, the convention the capture columns use.
    """
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = parsedate_to_datetime(text)
        except (TypeError, ValueError):
            return None
        if parsed is None:
            return None
    if require_zone and parsed.tzinfo is None:
        return None
    return (parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)).timestamp()


class SnapshotChanged(KnowledgeError):
    pass


def fingerprint(path):
    wal = Path(str(path) + "-wal")
    if wal.exists() and wal.stat().st_size:
        raise SnapshotChanged("snapshot_changed")
    stat = Path(path).stat()
    return stat.st_ino, stat.st_size, stat.st_mtime_ns


def load_local_snapshot(database, receipt, cache):
    try:
        db = Path(database).resolve(strict=True)
        metadata = Path(receipt).resolve(strict=True)
        if db.parent != metadata.parent or not db.is_file() or not metadata.is_file():
            raise SnapshotChanged("snapshot_changed")
        signature = (str(db), fingerprint(db), str(metadata), fingerprint(metadata))
        if cache.get("signature") == signature:
            return cache["snapshot"]
        value = json.loads(metadata.read_text(encoding="utf-8"))
        if not isinstance(value, dict) or type(value.get("schema_version")) is not int or value["schema_version"] != 1:
            raise KnowledgeError("invalid local article receipt")
        snapshot_id = value.get("snapshot_id")
        digest = value.get("sqlite_sha256")
        observed_at = value.get("observed_at")
        if not isinstance(snapshot_id, str) or not snapshot_id.strip() or len(snapshot_id) > 128:
            raise KnowledgeError("invalid local article snapshot id")
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise KnowledgeError("invalid local article hash")
        if not isinstance(observed_at, str) or datetime.fromisoformat(observed_at.replace("Z", "+00:00")).tzinfo is None:
            raise KnowledgeError("invalid local article observation time")
        # ponytail: one verified mirror cache; hash only on promotion, revisit for very large mirrors.
        with db.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != digest or signature != (str(db), fingerprint(db), str(metadata), fingerprint(metadata)):
            raise SnapshotChanged("snapshot_changed")
        snapshot = {"database": db, "fingerprint": signature[1], "snapshot_id": snapshot_id, "observed_at": observed_at}
        cache.update(signature=signature, snapshot=snapshot)
        return snapshot
    except SnapshotChanged:
        raise
    except (OSError, ValueError, TypeError) as exc:
        raise KnowledgeError("local article snapshot is unavailable") from exc


@contextmanager
def _connection(database):
    fingerprint(database)
    conn = sqlite3.connect(Path(database).absolute().as_uri() + "?mode=ro&immutable=1", uri=True)
    conn.row_factory = sqlite3.Row
    conn.create_function("is_navigation_shell", 2, is_navigation_shell, deterministic=True)
    conn.create_function("parse_time", 1, parse_time, deterministic=True)
    try:
        conn.create_function("published_epoch", 1, lambda v: parse_time(v, require_zone=True), deterministic=True)
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        for table, captured in TABLES.values():
            columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
            required = {"id", "title", "url", "body", "title_translated", "body_translated", "translated_lang", "lang", captured}
            if not required.issubset(columns):
                raise KnowledgeError("local article mirror schema is incomplete")
        yield conn
    finally:
        conn.close()


def _rewrite_column(conn, table):
    """The 整理稿 column expression: the column, or ``NULL`` on an older mirror.

    Older mirrors were exported before ``body_rewritten`` existed; they must keep
    reading as "no 整理稿" instead of failing the whole snapshot.
    """
    columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
    return "body_rewritten" if "body_rewritten" in columns else "NULL"


def _rewrite_sql(conn, table):
    """Return ``(value, flag, count)`` SQL for the optional 整理稿 column."""
    column = _rewrite_column(conn, table)
    flag = f"length(trim(coalesce({column},'')))>0"
    return (f"{column} AS body_rewritten", f"{flag} AS rewrite_available", f"coalesce(sum({flag}),0) AS with_rewrite")


def _optional(conn, table, fields):
    """Select optional columns, as NULL on older mirrors that predate them."""
    columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
    return ",".join(field if field in columns else f"NULL AS {field}" for field in fields)


def _status_sql(conn, table):
    """Select the optional processing-state columns, as NULL on older mirrors."""
    return _optional(conn, table, STATUS_FIELDS)


def _scope_clauses(scope):
    """Return the WHERE clauses for one reader scope.

    The real success gate is Layer 2 ``ok`` under the shared value prompt, or an
    older verdict that keeps its Layer 1 non-``reject`` state (see
    ``body_quality.value_filter_clause``). A Layer 1 ``reject`` recorded next to an
    older ``ok`` is a contradiction and stays hidden; a current-version pass
    overrules it. ``all`` keeps every raw row.
    """
    if scope not in SCOPES:
        raise KnowledgeError("scope must be ai or all")
    if scope == "all":
        return []
    return ["body_available=1", value_filter_clause()]


def _order_sql(scope):
    """Sort by original publication, using capture time when unavailable."""
    return "coalesce(parse_time(published_at),parse_time(captured_at)) DESC,source,record_id DESC"


def _article_excerpt(row, item, lang):
    """Use the same matching-draft order as the UI, after paging and detection."""
    drafts = [(row['body_rewritten'], item['lang']), (row['body_translated'], item['translated_lang']), (row['body'], item['lang'])]
    for matching in (True, False):
        for text, language in drafts:
            if text and text.strip() and (not matching or (language or '').lower().replace('_', '-').split('-')[0] == lang):
                return clean_display_body(text.strip())[:240]
    return None


def _source(source):
    if not isinstance(source, str) or source not in TABLES:
        raise KnowledgeError("source must be wechat or rss")
    return TABLES[source]


def _summary(row):
    result = {field: row[field] for field in SUMMARY_FIELDS}
    result['lang'] = _reader_source_language(result['lang'], row['body'])
    for field in ("body_available", "translation_available", "rewrite_available"):
        result[field] = bool(result[field])
    return result


def _rows_sql(conn):
    parts = []
    for source, (table, captured) in TABLES.items():
        value, flag, _ = _rewrite_sql(conn, table)
        body = "CASE WHEN is_navigation_shell(body,title) THEN NULL ELSE body END"
        parts.append(
            f"SELECT '{source}' AS source,id AS record_id,title,title_translated,url AS source_url,lang,{captured} AS captured_at,"
            "length(trim(coalesce(body,'')))>0 AND NOT is_navigation_shell(body,title) AS body_available,length(trim(coalesce(body_translated,'')))>0 AND NOT is_navigation_shell(body_translated,NULL) AS translation_available,"
            f"{flag},{_status_sql(conn, table)},{_optional(conn, table, ('published_at', 'summary'))},{body} AS body,body_translated,{value},translated_lang FROM {table}"
        )
    return " UNION ALL ".join(parts)


def _display_match(row, needle):
    """Match on the visible text only: URL substrings must not count as a hit."""
    pattern = re.compile(r"(?<![a-z0-9_])" + re.escape(needle) + r"(?![a-z0-9_])") if needle.isascii() else None
    for field in SEARCH_FIELDS:
        value = row[field]
        if value:
            text = _BARE_URL.sub(" ", value).lower()
            if (pattern.search(text) if pattern else needle in text):
                return True
    return False


def list_local_articles(database_path, *, q="", source=None, limit=20, offset=0, has_body=False, scope="ai", lang="zh", published_from=None, published_before=None):
    if not isinstance(q, str) or len(q) > 512:
        raise KnowledgeError("query must be text up to 512 characters")
    if type(limit) is not int or not 1 <= limit <= 100 or type(offset) is not int or offset < 0:
        raise KnowledgeError("limit must be 1–100 and offset nonnegative integers")
    if type(has_body) is not bool:
        raise KnowledgeError("has_body must be boolean")
    if lang not in LANGS:
        raise KnowledgeError("lang must be zh or en")
    clauses, params = _scope_clauses(scope), []
    lower, upper = (parse_time(value, require_zone=True) for value in (published_from, published_before))
    if (published_from is not None and lower is None) or (published_before is not None and upper is None):
        raise KnowledgeError("publication bounds must include a date, time and timezone")
    if lower is not None and upper is not None and lower >= upper:
        raise KnowledgeError("published_from must precede published_before")
    if lower is not None:
        clauses.append("published_epoch(published_at)>=?")
        params.append(lower)
    if upper is not None:
        clauses.append("published_epoch(published_at)<?")
        params.append(upper)
    if has_body:
        clauses.append("body_available=1")
    if source is not None:
        _source(source)
        clauses.append("source=?")
        params.append(source)
    needle = q.strip().lower()
    if needle:
        # ponytail: literal text scan; add an index only after measured mirror latency warrants it.
        clauses.append("(" + " OR ".join(f"instr(lower(coalesce({field},'')),lower(?))>0" for field in SEARCH_FIELDS) + ")")
        params.extend([needle] * len(SEARCH_FIELDS))
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    selected = SUMMARY + ",body,body_translated,body_rewritten"
    with _connection(database_path) as conn:
        rows = conn.execute(
            f"SELECT {selected} FROM ({_rows_sql(conn)}){where} ORDER BY {_order_sql(scope)}",
            params,
        )
        items, skipped = [], 0
        for row in rows:
            # URL-only matches are dropped after the SQL prefilter; offset counts
            # only the records a reader can actually see.
            if needle and not _display_match(row, needle):
                continue
            if skipped < offset:
                skipped += 1
                continue
            items.append(row)
            if len(items) > limit:
                break
    page = []
    for row in items[:limit]:
        item = _summary(row)
        item['excerpt'] = _article_excerpt(row, item, lang)
        page.append(item)
    return {"items": page, "next_offset": offset + limit if len(items) > limit else None}


def read_local_article(database_path, source, record_id):
    table, captured = _source(source)
    if type(record_id) is not int or record_id < 1:
        raise KnowledgeError("record_id must be a positive integer")
    with _connection(database_path) as conn:
        value, flag, _ = _rewrite_sql(conn, table)
        row = conn.execute(
            f"SELECT '{source}' AS source,id AS record_id,title,title_translated,url AS source_url,lang,{captured} AS captured_at,"
            "length(trim(coalesce(body,'')))>0 AND NOT is_navigation_shell(body,title) AS body_available,length(trim(coalesce(body_translated,'')))>0 AND NOT is_navigation_shell(body_translated,NULL) AS translation_available,"
            f"{flag},{_status_sql(conn, table)},{_optional(conn, table, ('published_at', 'summary'))},body,body_translated,{value},translated_lang FROM {table} WHERE id=?", (record_id,),
        ).fetchone()
    if row is None:
        raise KnowledgeNotFound("article not found")
    item = _summary(row)
    item.update({field: row[field] for field in ("body", "body_translated", "body_rewritten")})
    if not item["body_available"]:
        item["body"] = None
    if not item["translation_available"]:
        item["body_translated"] = None
    item["summary"] = row["summary"]
    item["summary_html"] = render_body(row["summary"], item["source_url"])
    return item


def local_article_counts(database_path, scope="ai"):
    extra = "".join(f" AND {clause}" for clause in _scope_clauses(scope))
    with _connection(database_path) as conn:
        rows = _rows_sql(conn)
        return {
            source: dict(conn.execute(
                "SELECT count(*) AS total,coalesce(sum(body_available),0) AS with_body,"
                "coalesce(sum(translation_available),0) AS with_translation,"
                f"coalesce(sum(rewrite_available),0) AS with_rewrite FROM ({rows}) WHERE source=?{extra}",
                (source,),
            ).fetchone())
            for source in TABLES
        }
