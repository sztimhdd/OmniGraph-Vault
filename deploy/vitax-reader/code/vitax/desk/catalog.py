"""Disposable search projection of one verified release."""
from contextlib import closing
from datetime import datetime
from hashlib import sha256, file_digest
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from zoneinfo import ZoneInfo
import html
import json
import os
import re
import sqlite3
import tempfile

from vitax.body_quality import clean_display_body
from vitax.local_articles import _connection, _rows_sql, _scope_clauses, load_local_snapshot, parse_time

BASE = Path(__file__).resolve().parents[3]
PUBLIC = BASE / 'public.sqlite'
LIBRARY = BASE / 'articles.sqlite'
INDEX = BASE / 'reader.sqlite'
CLOCK = ZoneInfo('America/Halifax')
HAN = re.compile(r'([\u3400-\u9fff])')
NOISE = re.compile(r'!\[[^\]]*\]\([^)]*\)|https?://[^\s<>")]+|<[^>]{1,500}>|data:image/\S+', re.I)


def plain(body):
    text = re.sub(r'!\[[^\]\n]*\]\(data:image/svg\+xml,[^\n]*?%3C/svg%3E\)', ' ', body or '', flags=re.I)
    text = NOISE.sub(' ', clean_display_body(text) or '')
    return ' '.join(html.unescape(re.sub(r'[*#\x60~\[\]()]', ' ', text)).split())


def segment(text):
    return HAN.sub(r' \1 ', text).casefold()


def expression(query):
    groups = []
    for term in query.split():
        words = re.findall(r'[^\W_]+',segment(term))
        if words:
            groups.append('"' + ' '.join(words) + '"')
    return ' AND '.join(dict.fromkeys(groups))


def day(value):
    return datetime.fromtimestamp(value, CLOCK).date().isoformat() if value else None


def group_key(source, url, body):
    # Different captures have different image paths. Group only stable publisher IDs.
    if source=='wechat':
        link = urlsplit(url)
        query = parse_qs(link.query)
        fields = ('__biz','mid','idx','sn')
        if link.hostname=='mp.weixin.qq.com' and all(len(query.get(k,[]))==1 for k in fields):
            identity = json.dumps([query[k][0] for k in fields])
            return 'wx-'+sha256(identity.encode()).hexdigest()
    return sha256(body.encode()).hexdigest()


def file_hash(path):
    with path.open('rb') as f:
        return file_digest(f, 'sha256').hexdigest()


def signature():
    snapshot = load_local_snapshot(LIBRARY, BASE / 'receipt.json', {})
    manifest = json.loads((BASE / 'manifest.json').read_text())
    with closing(sqlite3.connect(PUBLIC.as_uri()+'?immutable=1', uri=True)) as db:
        release = db.execute("SELECT value FROM metadata WHERE key='release_id'").fetchone()[0]
    if manifest['release_id'] != release or manifest['digest']['snapshot_id'] != snapshot['snapshot_id']:
        raise ValueError('release/snapshot mismatch')
    return dict(release=release, snapshot=snapshot['snapshot_id'], observed=snapshot['observed_at'],
                public=file_hash(PUBLIC), format=file_hash(Path(__file__)))


def build(db, identity):
    db.executescript("""
        CREATE TABLE meta(name TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE entries(id TEXT PRIMARY KEY, source TEXT, record_id INTEGER, title TEXT,
            title_translated TEXT, domain TEXT, published TEXT, updated TEXT, captured TEXT,
            translation INTEGER, reason TEXT, summary TEXT, minutes INTEGER, digest TEXT);
        CREATE INDEX by_group ON entries(digest);
        CREATE VIRTUAL TABLE lookup USING fts5(title, prose, content='', tokenize='unicode61');
        CREATE TABLE refs(wiki TEXT, id TEXT, evidence TEXT, PRIMARY KEY(wiki,id));
        CREATE INDEX reverse_refs ON refs(id);
        CREATE TABLE edges(id TEXT, lhs TEXT, verb TEXT, rhs TEXT, evidence TEXT);
        CREATE INDEX by_doc ON edges(id);
    """)
    db.executemany('INSERT INTO meta VALUES (?,?)', identity.items())
    known = {}
    observed = parse_time(identity['observed'])
    articles = {}
    with _connection(LIBRARY) as src:
        if any(c[1]=='update_time' for c in src.execute('PRAGMA table_info(articles)')):
            known = {key:(sha256(url.encode()).hexdigest(),int(ts))
                     for key,url,ts in src.execute('SELECT id,url,update_time FROM articles')
                     if url and str(ts).isdigit() and len(str(ts))<=10}
        sql = 'SELECT * FROM ('+_rows_sql(src)+') WHERE '+' AND '.join(_scope_clauses('ai'))
        for row in src.execute(sql):
            source, key = row['source'], row['record_id']
            doc = f'{source}-{key}'
            url = row['source_url'] or ''
            updated = None
            if source == 'wechat' and key in known:
                digest, ts = known[key]
                if digest == sha256(url.encode()).hexdigest() and 0 < ts <= observed:
                    updated = day(ts)
            original = plain(row['body'])
            translation = plain(row['body_translated']) if row['translation_available'] else ''
            rewrite = plain(row['body_rewritten'])
            blurb = translation if (row['translated_lang'] or '').startswith('zh') else original
            minutes = max(1, round((len(HAN.findall(blurb)) + len(blurb.split())*1.5)/400))
            published = parse_time(row['published_at'],require_zone=True)
            if published and published > observed:
                published = None
            reason = re.sub(r'^(substantive|ok)\s*[:：]\s*','',row['layer2_reason'] or '',flags=re.I)
            title = row['title'] or ''
            other = row['title_translated'] or ''
            idx = db.execute('INSERT INTO entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                (doc,source,key,title,other,urlsplit(url).hostname,day(published),updated,
                 day(parse_time(row['captured_at'])),bool(translation),reason[:92],blurb[:165],minutes,
                 group_key(source,url,row['body']))).lastrowid
            db.execute('INSERT INTO lookup(rowid,title,prose) VALUES(?,?,?)',
                       (idx,segment(title+' '+other),segment(' '.join([original,translation,rewrite]))))
            articles[doc] = (url,row['body'])
    db.execute("ATTACH DATABASE ? AS pub",(PUBLIC.as_uri()+'?immutable=1',))
    # An article ID alone cannot attest to a quote from a different revision.
    verified = {}
    for eid,doc,url,quote in db.execute("""SELECT evidence_id,doc_id,source_url,quote
            FROM pub.evidence JOIN pub.documents USING(revision_id)"""):
        if doc in articles and articles[doc][0] == url and len(quote.strip()) >= 12 and quote in articles[doc][1]:
            verified[eid] = doc
    for key,title,body in db.execute("SELECT knowledge_id,title,body FROM pub.knowledge WHERE kind='wiki'"):
        idx = db.execute("INSERT INTO entries(id,source,title,summary) VALUES (?,'wiki',?,?)",
                         (key,title,plain(body)[:158])).lastrowid
        db.execute('INSERT INTO lookup(rowid,title,prose) VALUES(?,?,?)',(idx,segment(title),segment(plain(body))))
    for wiki,eid in db.execute("""SELECT knowledge_id,evidence_id FROM pub.knowledge_evidence
            JOIN pub.knowledge USING(knowledge_id) WHERE kind='wiki' ORDER BY position"""):
        if eid in verified:
            db.execute('INSERT OR IGNORE INTO refs VALUES (?,?,?)',(wiki,verified[eid],eid))
    for left,verb,right,eid in db.execute("""SELECT l.name,relation_type,r.name,evidence_id
            FROM pub.relations t JOIN pub.entities l ON t.source_id=l.entity_id
            JOIN pub.entities r ON t.target_id=r.entity_id JOIN pub.relation_evidence USING(relation_id)"""):
        if eid in verified:
            db.execute('INSERT INTO edges VALUES(?,?,?,?,?)',(verified[eid],left,verb,right,eid))
    db.execute("INSERT INTO lookup(lookup) VALUES ('optimize')")
    db.commit()
    if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        raise ValueError('index integrity')


def ensure_index():
    identity = signature()
    if INDEX.exists():
        try:
            with closing(sqlite3.connect(INDEX.as_uri()+'?immutable=1',uri=True)) as db:
                if dict(db.execute('SELECT * FROM meta')) == identity and db.execute('PRAGMA quick_check').fetchone()[0]=='ok':
                    return identity
        except sqlite3.Error:
            pass
    with tempfile.NamedTemporaryFile(dir=BASE, prefix='.building-',delete=False) as tmp:
        target = Path(tmp.name)
    try:
        with closing(sqlite3.connect(target,uri=True)) as db:
            build(db,identity)
        if signature() != identity:
            raise ValueError('release changed during build')
        os.replace(target,INDEX)
    finally:
        target.unlink(missing_ok=True)
    return identity


if __name__=='__main__':
    ensure_index()

