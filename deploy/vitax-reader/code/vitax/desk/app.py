"""Public reading routes for an immutable VitaX release."""
from contextlib import closing, contextmanager
from hashlib import sha256
from datetime import timedelta, date
from pathlib import Path
import json
import re
import sqlite3

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from vitax.local_articles import render_body, read_local_article, parse_time
from vitax.body_quality import knowledge_display_body
from .catalog import BASE, INDEX, LIBRARY, PUBLIC, day, ensure_index, expression, plain

UI = Path(__file__).parent
router = APIRouter()
identity = ensure_index()


@contextmanager
def database():
    with closing(sqlite3.connect(INDEX.as_uri()+'?immutable=1',uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('ATTACH DATABASE ? AS pub',(PUBLIC.as_uri()+'?immutable=1',))
        db.execute('ATTACH DATABASE ? AS lib',(LIBRARY.as_uri()+'?immutable=1',))
        db.execute('PRAGMA query_only=ON')
        if dict(db.execute('SELECT * FROM meta')) != identity:
            raise HTTPException(409,'snapshot changed')
        yield db


def snippet(db, item, q):
    terms = q.lower().split()
    if item['source']=='wiki':
        fields = [('Wiki',db.execute('SELECT body FROM pub.knowledge WHERE knowledge_id=?',(item['id'],)).fetchone()[0])]
    else:
        table = 'articles' if item['source']=='wechat' else 'rss_articles'
        row = db.execute(f'SELECT body,body_translated,body_rewritten FROM lib.{table} WHERE id=?',(item['record_id'],)).fetchone()
        fields = zip(['原文','译文','整理稿'],row)
    best = (0,0)
    for label,body in fields:
        if not body:
            continue
        text = plain(body)
        lower = text.lower()
        for term in terms:
            pos = lower.find(term)
            if pos<0:
                continue
            start = max(0,pos-45)
            fragment = text[start:start+164]
            score = (sum(t in fragment.lower() for t in terms),len(term))
            if score > best:
                item.update(summary=('…' if start else '')+fragment, match=label)
                best = score


def select_items(db, q, source, limit, offset=0, sort='rank'):
    where, params = [], []
    join = ''
    order = "coalesce(d.published,d.updated) DESC,d.captured DESC,d.id"
    if source == 'articles':
        where.append("d.source!='wiki'")
    elif source:
        where.append('d.source=?')
        params.append(source)
    if q:
        match = expression(q)
        if not match:
            return [],False
        join = 'JOIN lookup ON lookup.rowid=d.rowid'
        where.append('lookup MATCH ?')
        params.append(match)
        if sort=='rank':
            title_terms = list(dict.fromkeys(q.lower().split()))
            title_hits = ' + '.join("(instr(lower(d.title||' '||coalesce(d.title_translated,'')),?)>0)" for _ in title_terms)
            params.extend(title_terms)
            params.append(q.lower())
            order = '(' + title_hits + ") DESC,(instr(lower(d.title||' '||coalesce(d.title_translated,'')),?)>0) DESC,bm25(lookup,15.0,1.0),"+order
    if source=='wiki' and not q:
        order = 'title COLLATE NOCASE'
    predicate = ' WHERE '+' AND '.join(where) if where else ''
    rows = db.execute(f'SELECT d.* FROM entries d {join}{predicate} ORDER BY {order}',params)
    items, seen = [],set()
    for row in rows:
        key = row['digest'] or row['id']
        if key in seen:
            continue
        seen.add(key)
        if len(seen)<=offset:
            continue
        if len(items)==limit:
            return items,True
        item = dict(row)
        if item['digest']:
            item['versions_count'] = db.execute('SELECT count(*) FROM entries WHERE digest=?',(item['digest'],)).fetchone()[0]
        if q:
            snippet(db,item,q)
        items.append(item)
    return items,False


@router.get('/desk/search')
def search(q: str=Query('',max_length=128),source: str=Query('articles',pattern='^(articles|rss|wechat|wiki)$'),
           limit: int=Query(10,ge=1,le=30),offset: int=Query(0,ge=0,le=100000),
           sort: str=Query('rank',pattern='^(rank|recent)$')):
    with database() as db:
        items, more = select_items(db,q.strip(),source,limit,offset,sort)
        wikis = []
        if q.strip() and sort=='rank' and source=='articles' and not offset:
            wikis,_ = select_items(db,q.strip(),'wiki',4)
        return dict(items=items,wikis=wikis,more=more)


@router.get('/desk/today')
def today():
    with database() as db:
        current = day(parse_time(identity['observed']))
        cutoff = (date.fromisoformat(current)-timedelta(days=6)).isoformat()
        rows = db.execute("""SELECT * FROM entries WHERE coalesce(published,updated) BETWEEN ? AND ?
            ORDER BY coalesce(published,updated) DESC,minutes DESC,captured DESC,id""",(cutoff,current))
        items, seen, used = [],set(),0
        for row in rows:
            if row['domain'] in seen or row['digest'] in seen or used+row['minutes']>10:
                continue
            items.append(dict(row))
            used += row['minutes']
            seen.update([row['domain'],row['digest']])
            if len(items)==3:
                break
        digest = (BASE/'site/digest/home.html').read_text()
        issue = json.loads(re.search(r'id="edition-data">(.*?)</script>',digest,re.S).group(1))['issue']
        picks = [issue[k] for k in ('date','title','slug','dek')]
        topics = {}
        for item in items:
            topic = db.execute("""SELECT d.id,d.title,
                (SELECT count(DISTINCT e.digest) FROM refs x JOIN entries e ON e.id=x.id WHERE x.wiki=r.wiki) n
                FROM refs r JOIN entries d ON r.wiki=d.id
                WHERE r.id=? AND length(d.title)>=3 ORDER BY n,d.id LIMIT 1""",(item['id'],)).fetchone()
            if topic:
                topics[topic['id']] = dict(topic)
        return dict(date=current,items=items,minutes=used,digest=picks,topics=list(topics.values()),
                    total=db.execute('SELECT count(distinct digest) FROM entries').fetchone()[0])


@router.get('/desk/item/{key}')
def item(key: str, evidence: str='', snapshot: str=''):
    if snapshot and (not identity or snapshot!=identity['snapshot']):
        raise HTTPException(409,'snapshot changed')
    with database() as db:
        hit = db.execute('SELECT * FROM entries WHERE id=?',(key,)).fetchone()
        if not hit:
            raise HTTPException(404,'article not found')
        result = dict(hit)
        result['snapshot']=identity['snapshot']
        if hit['source']=='wiki':
            raw = db.execute("SELECT body FROM pub.knowledge WHERE knowledge_id=? AND kind='wiki'",(key,)).fetchone()[0]
            result['body_html'] = render_body(knowledge_display_body(raw))
            result['versions'] = {'原文':sha256(raw.encode()).hexdigest()}
            result['links'] = [dict(r) for r in db.execute("""SELECT d.id,d.title,d.title_translated,d.source,
                r.evidence,substr(e.quote,1,130) quote FROM refs r JOIN entries d ON r.id=d.id
                JOIN pub.evidence e ON r.evidence=e.evidence_id WHERE r.wiki=? GROUP BY d.digest
                ORDER BY max(coalesce(d.published,d.updated)) DESC,d.id LIMIT 12""",(key,))]
            return result
        data = read_local_article(LIBRARY,hit['source'],hit['record_id'])
        result['versions'] = {}
        for view,name in [('body','原文'),('body_translated','译文'),('body_rewritten','整理稿')]:
            result[view+'_html'] = render_body(data.get(view), data['source_url'])
            if data.get(view):
                result['versions'][name] = sha256(data[view].encode()).hexdigest()
        result.update(url=data['source_url'],lang=data['lang'],translated_lang=data['translated_lang'])
        result['links'] = [dict(r) for r in db.execute("""SELECT d.id,d.title,d.source,
            (SELECT count(DISTINCT e.digest) FROM refs f JOIN entries e ON e.id=f.id WHERE f.wiki=r.wiki) n FROM refs r JOIN entries d ON d.id=r.wiki
            WHERE r.id=? ORDER BY n, d.title LIMIT 8""",(key,))]
        result['edges'] = [dict(r) for r in db.execute("""SELECT lhs,verb,rhs,evidence,
            substr(quote,1,220) quote FROM edges JOIN pub.evidence ON evidence=evidence_id
            WHERE id=? GROUP BY lhs,verb,rhs ORDER BY length(quote) DESC LIMIT 10""",(key,))]
        result['copies'] = [dict(r) for r in db.execute(
            'SELECT id,title,captured FROM entries WHERE digest=? AND id!=? ORDER BY captured DESC',(hit['digest'],key))]
        if evidence:
            found = db.execute("""SELECT quote FROM pub.evidence JOIN pub.documents USING(revision_id)
                WHERE doc_id=? AND source_url=? AND evidence_id=?""",(key,data['source_url'],evidence)).fetchone()
            if not found or found['quote'] not in data['body']:
                raise HTTPException(409,'citation no longer matches this source')
            result['quote'] = found['quote']
            result['quote_html'] = render_body(found['quote'],data['source_url'])
        return result


@router.get('/desk/{name}')
def asset(name: str):
    if name not in ('desk.js','desk.css'):
        raise HTTPException(404)
    return FileResponse(UI/name, headers={'Cache-Control':'no-cache'})
