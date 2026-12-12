"""Conservative, dependency-free recognition of an extracted navigation shell."""
from __future__ import annotations

import re
from html.parser import HTMLParser

_NAV_HEADING = re.compile(
    r"(?im)^\s*(?:#{1,6}\s*)?(?:recent articles|related (?:articles|posts)|"
    r"recent posts|latest posts|you may also like|最新文章|相关文章|近期文章)\s*$"
)
_LINK = re.compile(r"(?<!!)\[[^\]]*\]\([^\n)]*\)")
_DATE = re.compile(
    r"\b\d{1,4}(?:st|nd|rd|th)?\b|\b(?:January|February|March|April|May|June|"
    r"July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|"
    r"Sep|Oct|Nov|Dec|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b|[年月日]",
    re.I,
)

# The one Layer 2 value-prompt version: the classifier writes it, and the reader
# and the paid producer compare against it. ``lib/article_filter`` keeps the same
# literal as its ``PROMPT_VERSION_LAYER2``. A row whose column is missing or NULL
# carries an older verdict, so a missing column is never read as current.
VALUE_FILTER_VERSION: str = "layer2_value_v3_20261016"

_PERMISSION_PAGE = re.compile(
    r"scan with weixin to use this mini program|微信扫一扫可打开此内容", re.I
)
_PERMISSION_UI = re.compile(
    r"scan with weixin to use this mini program|微信扫一扫可打开此内容|使用完整服务|"
    r"\b(?:got it|cancel|allow|video|mini program|like|share|comment|favorite)\b", re.I
)
_PERMISSION_CONTROLS = re.compile(
    r"^\s*×\s*分析\s*$|"
    r"^[^\w\r\n]*Video\s+Mini Program\s+Like\s*[，,]\s*轻点两下取消赞\s+"
    r"Wow\s*[，,]\s*轻点两下取消在看\s+Share\s+Comment\s+Favorite\s+听过\s*$",
    re.I | re.M,
)


class _ShellText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.anchor_depth = 0
        self.protected = False

    def handle_starttag(self, tag, attrs):
        if tag == "img" or (not self.anchor_depth and tag in ("pre", "code", "blockquote", "table")):
            self.protected = True
        if tag == "a":
            self.anchor_depth += 1
        if tag in ("p", "li", "div", "br", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag == "a":
            self.anchor_depth = max(0, self.anchor_depth - 1)
        if tag in ("p", "li", "div", "h1", "h2", "h3", "h4", "h5", "h6"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.anchor_depth:
            self.parts.append(data)


def _normalized_heading(text: str) -> str:
    return " ".join(re.sub(r"^\s*#{1,6}\s*", "", text).split()).casefold()


def is_page_template_candidate(body: str | None, title: str | None = None) -> bool:
    """Only a re-extraction hint: mismatched homepage heading and trailing year menu."""
    if not body or not title:
        return False
    lines = [line.strip() for line in body.splitlines() if line.strip()]
    if not lines:
        return False
    home = re.fullmatch(r"#{1,6}\s+\[([^\]]+)\]\(/\)", lines[0])
    if not home or _normalized_heading(home[1]) == _normalized_heading(title):
        return False
    years = []
    for line in reversed(lines):
        if not re.search(r"\w", line):
            continue
        year = re.fullmatch(r"[*+-]\s+\[(\d{4})\]\(/\1/\)", line)
        if not year:
            break
        years.append(int(year[1]))
    return len(years) >= 3 and all(a - b == 1 for a, b in zip(years, years[1:]))


def is_verification_shell(body: str | None) -> bool:
    """Recognize the standalone English verification UI, without authored residue."""
    if not body:
        return False
    text = re.sub(r"(?m)^\s*#{1,6}\s+", "", body).strip()
    return re.fullmatch(
        r"(?:Abnormal Environment\s+)?The current environment is abnormal\.\s*"
        r"Complete verification to continue accessing\.\s*Go to verify", text, re.I
    ) is not None


def is_navigation_shell(body: str | None, title: str | None = None) -> bool:
    """True only for a standalone navigation heading with no substantive content.

    Length and link density are not evidence. Author commentary, quotes, code,
    tables, images and a title supporting an authored link collection preserve the body.
    """
    if is_verification_shell(body):
        return True
    if body and _PERMISSION_PAGE.search(body):
        # Only a permission UI with no authored residue is a shell; titles never rescue it.
        text = re.sub(r"!\[(?:(?:avatar|author|image|头像|作者头像|图片)[^\]]*)?\]\([^\n)]*\)", "", body, flags=re.I)
        text = re.sub(r"(?<!!)\[([^\]]*)\]\((?:[^()\n]|\([^()\n]*\))*\)", r"\1", text)
        text = _PERMISSION_CONTROLS.sub("", text)
        if not re.search(r"\w", _PERMISSION_UI.sub("", text)):
            return True
    if not body or re.search(r"!\[[^\]]*\]\(", body):
        return False
    if re.search(r"```|`[^`]+`|^\s*>|^.*\|.*\|", _LINK.sub("", body), re.M):
        return False
    if re.search(r"\b(?:roundup|links?|bookmarks?|reading list|digest)\b|链接合集|书签|阅读清单", title or "", re.I):
        return False
    text = body
    if re.search(r"</?[a-z][^>]*>", body, re.I):
        parsed = _ShellText()
        parsed.feed(body)
        if parsed.protected:
            return False
        text = "".join(parsed.parts)
    if not _NAV_HEADING.search(text):
        return False
    if title and any(
        _normalized_heading(title) == _normalized_heading(match.group())
        for match in _NAV_HEADING.finditer(text)
    ):
        return False
    residue = _NAV_HEADING.sub("", text)
    residue = _LINK.sub("", residue)
    residue = _DATE.sub("", residue)
    return not re.search(r"\w", residue)


def value_filter_clause() -> str:
    """Reading gate: Layer 2 ``ok``, either judged by the current value prompt or
    an older verdict that still keeps its Layer 1 non-``reject`` state.

    A current-version pass stands on its own and may overrule an old metadata
    reject; an older ``ok`` next to a Layer 1 ``reject`` is the known
    contradiction and stays hidden until it is re-screened. A mirror that predates
    the version column selects it as NULL, which reads as an older verdict.
    """
    return ("layer2_verdict='ok' AND ("
            f"layer2_prompt_version IS '{VALUE_FILTER_VERSION}' OR "
            "layer1_verdict IS NULL OR layer1_verdict<>'reject')")


def value_processing_clause() -> str:
    """Paid-work gate: only a current-version Layer 2 ``ok``.

    Older verdicts keep reading; they wait for re-screening instead of consuming
    the paid queue, so a version bump never silently re-buys history.
    """
    return (f"layer2_verdict='ok' AND layer2_prompt_version IS '{VALUE_FILTER_VERSION}' "
            "AND NOT is_navigation_shell(body,NULL)")


# Preserve literal examples before matching display noise or sampling prose.
_LITERAL = re.compile(
    r"(?m)^ {0,3}(?P<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?P=fence)[ \t]*(?:\n|$)|\Z)"
    r"|<(?:pre|code)\b[^>]*>[\s\S]*?(?:</(?:pre|code)>|\Z)"
    r"|`[^`\n]+`|^(?: {4}|\t)[^\n]*(?:\n|$)", re.I)


def reader_prose(text):
    """Remove code before taking the bounded language sample."""
    prose = _LITERAL.sub(' ', text or '')
    prose = '\n'.join(line for line in prose.splitlines()
                     if not re.search(r':=|=>|^\s*(?:def|class|import|from|return|const|let|function)\s', line))
    return re.sub(r'https?://[^\s<>]+|www\.[^\s<>]+|<[^>]+>', ' ', prose)


# --- Display cleaning shared by the reader and the producer's write-back -------
# WeChat injects its own reading UI and the capture appends machine image lines;
# neither is authored prose. Publisher follow/promotion blocks end the body.

_PLATFORM_UI_LINE = re.compile(
    r"(?im)^[ \t]*;\)[ \t]*_{3,}[ \t]*$(?:\n)?"
    r"|^[ \t]*在小说阅读器(?:读本章|中沉浸阅读)[ \t]*$(?:\n)?"
    r"|^[ \t]*去阅读[ \t]*$(?:\n)?"
    r"|^[ \t]*(?:Read this chapter in the novel reader|Go to read|Immersive reading in the novel reader)[ \t]*$(?:\n)?"
)
_CAPTURE_APPENDIX_LINE = re.compile(r"^[ \t]*Image\s+\d+\s+from\s+article\b[^\n]*$")
# Whole phrases that only appear in publisher follows/promotions, in either language.
# A bare word like 购买/订阅/转载 is legitimate technical prose ("购买 GPU 与调用 API
# 的成本"), so it is never enough on its own to call a trailing paragraph an ad.
_TAIL_AD_MARKERS = ('购买本书','本书适合','扫码关注','扫码购买','扫码加','扫描二维码','关注公众号','关注本公众号','点赞在看','点击在看','限时优惠','优惠券','折扣码','往期推荐','更多精彩','转载声明','未经授权','禁止转载','作者简介','投稿邮箱','订阅本公众号','商务合作','加微信','进群','赞赏',
                    'buy the book','get the book','purchase the book','buy this book','get your copy',
                    'the book is available','follow us on wechat','join our wechat group','wechat group')
_TAIL_AD_MAX_CHARS = 400
_TAIL_KEEP_RATIO = 0.6


def _literal_parts(text):
    end = 0
    parts = []
    for match in _LITERAL.finditer(text):
        parts.extend((text[end:match.start()], match.group()))
        end = match.end()
    return parts + [text[end:]]


def strip_platform_ui(text: str | None) -> str | None:
    """Drop the injected reading-UI lines; every other line keeps its exact bytes."""
    if not isinstance(text, str) or not text.strip():
        return text
    return ''.join(part if index % 2 else _PLATFORM_UI_LINE.sub('', part)
                   for index, part in enumerate(_literal_parts(text)))


def _is_tail_ad(block: str) -> bool:
    """One short trailing block carrying a known promotion marker; never a code block."""
    flat = block.strip()
    if len(flat) > _TAIL_AD_MAX_CHARS or _LITERAL.search(block) or re.search(r'[|<>]|!\[|(?<!!)\[.*?\]\(', block):
        return False
    flat = re.sub(r'^[#* _>]+', '', flat).lower()
    return flat.startswith(_TAIL_AD_MARKERS + ('if you enjoyed this book, buy the book', 'join our wechat group'))


def strip_tail_noise(text: str | None) -> str | None:
    """Drop a trailing capture image appendix and known trailing ads from one display copy.

    Everything above the removed tail keeps its exact bytes, so code, tables, links and
    image references survive. Returns ``text`` unchanged when nothing matched.
    """
    if not isinstance(text, str) or not text.strip():
        return text
    literals = [(m.start(), m.end()) for m in _LITERAL.finditer(text)]
    lines = text.split('\n')
    end = len(lines)
    while end:
        index = end - 1
        while index >= 0 and not lines[index].strip():
            index -= 1
        line_start = sum(len(line) + 1 for line in lines[:index])
        if index < 0 or any(a <= line_start < b for a, b in literals) or not _CAPTURE_APPENDIX_LINE.match(lines[index]):
            break
        end = index
    head = '\n'.join(lines[:end])
    footer_removed = False
    # A complete submission/contact/follow footer is publisher UI, not article discussion.
    for match in re.finditer(r'(?im)^[ \t]*[*# ]*(?:投[ \t]*稿[ \t]*通[ \t]*道|Submission Channel)[*# :：]*$', head):
        tail = head[match.start():]
        if (any(a <= match.start() < b for a, b in literals) or _LITERAL.search(tail)
                or re.search(r'!?\[[^\]]*\]\(|<[^>]+>', tail)):
            continue
        contact = re.search(r'(?i)(?:投稿邮箱|Submission email)\s*[:：]\s*[^\s@]+@[^\s@]+', tail)
        outreach = re.search(r'(?i)(?:小编微信|editor.{0,40}WeChat|WeChat.{0,40}editor)', tail)
        follow = re.search(r'(?i)(?:关注.{0,20}订阅|follow.{0,40}subscribe)', tail)
        if contact and outreach and follow and re.search(r'(?m)^\s*·\s*\Z', tail):
            head = head[:match.start()].rstrip()
            footer_removed = True
            break
    cut = len(head)
    while cut:
        stripped = head[:cut].rstrip()
        start = stripped.rfind('\n\n') if stripped else -1
        block = stripped[start + 2:] if start >= 0 else stripped
        block_start = start + 2 if start >= 0 else 0
        if any(a <= block_start < b for a, b in literals) or not _is_tail_ad(block):
            break
        cut = start + 2 if start >= 0 else 0
    if cut != len(head) and len(head[:cut].strip()) < _TAIL_KEEP_RATIO * len(head.strip()):
        cut = len(head)             # never gut an article to remove a tail
    if end == len(lines) and cut == len(head) and not footer_removed:
        return text
    return head[:cut].rstrip() or text


def clean_display_body(text: str | None) -> str | None:
    """The one cleaning both readers show: injected UI lines, then a trailing ad."""
    return strip_tail_noise(strip_platform_ui(text))


def knowledge_display_body(text):
    """Hide legacy citation protocol markers outside code in the reading copy only."""
    pattern = re.compile(r"\[citation:evidence-[0-9a-f]{20}\]|[（(](?:citation_id\s+)?evidence-[0-9a-f]{20}(?:\s*[、,，]\s*evidence-[0-9a-f]{20})*[）)]")
    parts, cursor = [], 0
    protected = re.compile(_LITERAL.pattern + r'|!?\[(?:[^\[\]\n]|\[[^\]\n]*\])*\]\([^\n]*?\)', _LITERAL.flags)
    for match in protected.finditer(text):
        parts.extend((pattern.sub('', text[cursor:match.start()]), match.group()))
        cursor = match.end()
    parts.append(pattern.sub('', text[cursor:]))
    return ''.join(parts)
