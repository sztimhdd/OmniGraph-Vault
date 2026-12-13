if (location.hash === '#daily' && !location.search) location.replace('/digest/home.html#daily')
const $ = s => document.querySelector(s)
const all = s => [...document.querySelectorAll(s)]
const main = $('#main')
const params = new URLSearchParams(location.search)
const query = (params.get('q') || '').trim()
const browse = params.get('browse') || 'articles'
const key = params.get('id')
const escape = v => String(v ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]))
const path = args => '/?' + new URLSearchParams(args).toString()
const clean = s => s.replace(/\s+/g,' ').trim()
const title = x => x.source === 'rss' && x.title_translated || x.title
const label = x => x.source === 'wechat' ? '微信' : x.source === 'wiki' ? 'Wiki' : x.domain || 'RSS'
const dateText = x => x.published ? x.published+' 发表' : x.updated ? x.updated+' 来源更新' : x.captured ? x.captured+' 收录' : ''
const language = code => ({en:'English',zh:'中文'})[code?.split('-')[0]] || '语种待核'
const storageKey = 'vitax.desk.1'
let shelf = {}
try {
  const stored=JSON.parse(localStorage.getItem(storageKey) || '{}')
  if (stored && typeof stored==='object') shelf=stored
} catch {}
let timer
function toast(message) {
  $('#notice').textContent = message
  clearTimeout(timer)
  timer = setTimeout(()=> $('#notice').textContent='', 2800)
}
function persist() {
  try { localStorage.setItem(storageKey,JSON.stringify(shelf)); return true }
  catch { toast('浏览器存储不可用，这次操作仅在当前页面有效') }
}
function theme() {
  document.documentElement.dataset.theme = shelf.theme || 'light'
  $('#theme').setAttribute('aria-pressed',String(shelf.theme==='dark'))
}
theme()
$('#theme').onclick = () => {
  shelf.theme = shelf.theme==='dark' ? 'light' : 'dark'
  theme()
  persist()
}
function updateCount() {
  $('#saved-count').textContent=Object.keys(shelf.saved || {}).length || ''
}
updateCount()
const input=$('input')
const matches=$('#matches')
input.value=query
let pendingSearch
let chosen=-1
function hideMatches() {
  clearTimeout(pendingSearch)
  matches.hidden=true
  chosen=-1
  input.setAttribute('aria-expanded','false')
  input.removeAttribute('aria-activedescendant')
}
input.oninput=()=>{
  hideMatches()
  const term=input.value.trim()
  if (!term) return
  pendingSearch=setTimeout(async()=>{
    try {
      const data=await api('search?'+new URLSearchParams({q:term,limit:4}))
      if (term!==input.value.trim() || document.activeElement!==input || input.matches(':placeholder-shown')) return
      const found=[...data.items,...data.wikis.slice(0,2)]
      matches.innerHTML=found.map((x,i)=>`<a id="option-${i}" role="option" href="${escape(path({id:x.id,q:term,view:x.match||'原文'}))}"><small>${escape(label(x))}</small>${escape(title(x))}</a>`).join('')+
        `<a role="option" id="option-${found.length}" href="${escape(path({q:term}))}">${found.length?'查看全部结果':'搜索全文'} →</a>`
      matches.hidden=false
      input.setAttribute('aria-expanded','true')
    } catch { hideMatches() }
  },220)
}
input.onkeydown=e=>{
  if (e.isComposing || matches.hidden) return
  if (e.key==='Escape') { e.preventDefault();hideMatches();return }
  const options=all('#matches a')
  if (e.key==='Enter' && chosen>=0) {
    e.preventDefault()
    options[chosen].click()
  }
  if (['ArrowUp','ArrowDown'].includes(e.key)) {
    e.preventDefault()
    chosen=(chosen+(e.key==='ArrowUp'?-1:1)+options.length)%options.length
    options.forEach((a,i)=>a.setAttribute('aria-selected',String(i===chosen)))
    input.setAttribute('aria-activedescendant',options[chosen].id)
  }
}
$('form').onfocusout=e=>{if(!e.currentTarget.contains(e.relatedTarget)) hideMatches()}
document.addEventListener('keydown',e=>{
  if (e.isComposing || e.altKey || $('dialog[open]')) return
  const k=e.key.toLowerCase()
  if ((e.ctrlKey||e.metaKey) && k==='k') { e.preventDefault();input.select();input.focus();return }
  if (e.ctrlKey || e.metaKey || e.target.closest('input,textarea,select,[contenteditable]')) return
  if (k==='/') { e.preventDefault();input.focus();return }
  const rows=all('.result h2 a')
  const current=rows.indexOf(document.activeElement)
  if (rows.length && ['j','k'].includes(k)) {
    const index=Math.min(rows.length-1,Math.max(0,current+(k==='j'?1:-1)))
    rows[index].focus({preventScroll:true})
    rows[index].scrollIntoView({block:'nearest'})
  }
  if (k==='s') (document.activeElement.closest('.result')||$('.heading'))?.querySelector('.save')?.click()
  if (k==='e') (document.activeElement.closest('.result')?.querySelector('.tick')||$('#read'))?.click()
  if (k==='b') {
    const pair=$('button[data-view="双语对照"]')
    if (pair) (pair.getAttribute('aria-pressed')==='true'?$('button[data-view="原文"]'):pair).click()
  }
})
window.addEventListener('pageshow',e=>{
  if (e.persisted) location.reload()
})

async function api(route) {
  const response = await fetch('/desk/'+route,{signal:AbortSignal.timeout(15000)})
  if (response.status===409) throw Error('原稿版本或引用已变化，请重新核对原文。')
  if (response.status===404) throw Error('这篇内容不在当前快照中。')
  if (!response.ok) throw Error('读取失败，请稍后重试。')
  return response.json()
}
function select(page) {
  for (const a of all('nav a')) if (a.dataset.page===page) a.setAttribute('aria-current','page')
}
function saveButton(x) {
  const saved = !!shelf.saved?.[x.id]
  return `<button class="save" data-key="${escape(x.id)}" data-title="${escape(title(x))}" aria-pressed="${saved}"
    aria-label="${saved?'取消收藏':'收藏'} · ${escape(title(x))}" title="${saved?'取消收藏':'收藏'}"><i></i></button>`
}
function row(x,lead=false) {
  const args={id:x.id}
  if (query) args.q=query
  if (x.match) args.view=x.match
  if (params.has('browse')) args.browse=browse
  if (params.has('offset')) args.offset=params.get('offset')
  if (params.has('sort')) args.sort=params.get('sort')
  const read=!!shelf.read?.[x.id]
  const meta=[label(x),dateText(x),x.minutes && '约 '+x.minutes+' 分钟',x.versions_count>1 && x.versions_count+' 次收录']
  const sub=title(x)!==x.title?x.title:''
  const text=lead?x.reason:x.summary
  return `<article class="result ${lead?'lead':''}" data-id="${escape(x.id)}">
    <button class="tick" aria-pressed="${read}" aria-label="${read?'标为未读':'标为已读'} · ${escape(title(x))}" title="${read?'已读，点击撤销':'标为已读'}"></button>
    <div class="entry"><div class="meta">${meta.filter(Boolean).map(v=>`<span>${escape(v)}</span>`).join('')}${x.translation?'<span class="bilingual">双语</span>':''}</div>
    <h2><a href="${escape(path(args))}">${escape(title(x))}</a></h2>
    ${sub?`<div class="original" lang="en">${escape(sub)}</div>`:''}
    ${text?`<p class="${lead?'reason':''}">${x.match?`<b>${escape(x.match)} · </b>`:''}${escape(text)}</p>`:''}
    </div>${saveButton(x)}</article>`
}
function related(x) {
  const args={id:x.id}
  if (x.evidence) args.evidence=x.evidence
  return `<a class="related" href="${escape(path(args))}"><strong>${escape(title(x))}</strong>
    ${x.n?`<small>${x.n} 篇关联原文</small>`:''}${x.quote?`<small>${escape(x.quote)}</small>`:''}</a>`
}
function readProgress() {
  const leads=all('.lead')
  if (!leads.length) return
  const count=leads.filter(el=>shelf.read?.[el.dataset.id]).length
  $('#progress').innerHTML=`已读 ${count} / ${leads.length}<span aria-hidden="true">${leads.map(el=>`<i class="${shelf.read?.[el.dataset.id]?'done':''}"></i>`).join('')}</span>`
}
function toggleRead(id) {
  shelf.read ||= {}
  shelf.read[id]=!shelf.read[id]
  const read=shelf.read[id]
  for(const el of all('.result')) {
    if(el.dataset.id!==id) continue
    const button=el.querySelector('.tick')
    button.setAttribute('aria-pressed',String(read))
    button.title=read?'已读，点击撤销':'标为已读'
    button.setAttribute('aria-label',(read?'标为未读':'标为已读')+' · '+el.querySelector('h2').textContent)
  }
  if ($('#read')) $('#read').textContent=read?'✓ 已读':'标为已读'
  readProgress()
  persist()
}
function cover(canvas,seed) {
  const ctx=canvas.getContext('2d')
  const tau=Math.PI*2
  let state=seed+17
  const rand=()=>((state=state*16807%2147483647)/2147483647)
  const dot=(x,y,r,color)=>{
    ctx.beginPath()
    ctx.arc(x,y,r,0,tau)
    ctx.fillStyle=color
    ctx.fill()
  }
  ctx.scale(2,2)
  for(let n=0;n<500;n++) dot(rand()*440,rand()*220,rand()*.75,'#f6ddb880')
  ctx.translate(271,109)
  ctx.rotate(-.27)
  ctx.lineWidth=.72
  for(let i=0;i<54;i++){
    ctx.beginPath()
    ctx.ellipse(0,0,89+i*.96,23+i*1.06,i*.044,0,tau)
    ctx.strokeStyle=i%8===0?'#ffd18d':'#e5aa5f8e'
    ctx.stroke()
  }
  for(let i=0;i<4;i++){
    const rx=152+i*29,ry=49+i*13,a=i*.19-.32
    ctx.save()
    ctx.rotate(a)
    ctx.beginPath()
    ctx.ellipse(0,0,rx,ry,0,0,tau)
    ctx.strokeStyle='#d8b98088'
    ctx.stroke()
    const t=rand()*tau
    dot(rx*Math.cos(t),ry*Math.sin(t),2+i,'#f7cb84')
    ctx.restore()
  }
  dot(0,0,12,'#ed784e')
  dot(-3,-4,5,'#ffa876')
}
function art() {
  const canvas=main.querySelector('canvas.cover')
  if (canvas) cover(canvas,Number(canvas.dataset.seed)||1)
}
function illustration(date) {
  return `<canvas class="cover" width="880" height="440" aria-hidden="true" data-seed="${escape(date.replaceAll('-',''))}"></canvas>`
}
async function home() {
  select('today')
  const d=await api('today')
  const [date,headline,slug,dek]=d.digest
  const formatted=new Date(d.date+'T12:00:00Z').toLocaleDateString('zh-CN',{timeZone:'America/Halifax',year:'numeric',month:'long',day:'numeric',weekday:'long'})
  main.innerHTML=`<div class="columns today"><section>
    <div class="eyebrow"><i class="sun" aria-hidden="true"></i>${escape(formatted)}<span>Halifax</span></div>
    <h1>十分钟早读</h1>
    <div class="strip"><span>近七天精选 ${d.items.length} 篇　·　预计 ${d.minutes} 分钟</span><span id="progress" aria-live="polite"></span></div>
    ${d.items.map(x=>row(x,true)).join('') || '<p class="empty">近七天没有符合时长的文章。可从文章库继续探索。</p>'}
    <a class="more" href="/?browse=articles">浏览 ${d.total.toLocaleString()} 组文章 →</a>
    <div id="watch"></div></section>
    <aside><a class="edition" href="${escape(path({digest:slug}))}">${illustration(date)}
      <div class="issue-label"><b>VitaX <em>Digest</em></b><time>${escape(date)}</time></div>
      <h2>${escape(headline)}</h2><p>${escape(dek)}</p><strong>读本期文摘 <span>↗</span></strong></a>
    <div class="sidehead">相关主题 <a href="/?browse=wiki">全部 Wiki →</a></div>
    ${d.topics.slice(0,3).map(related).join('')}</aside></div>`
  readProgress()
  art()
  for (const q of (shelf.watch || [])) {
    const area=document.createElement('section')
    area.innerHTML=`<div class="sidehead">${escape(q)} <a href="${escape(path({q}))}">我的追踪 →</a></div>`
    $('#watch').append(area)
    try {
      const latest=await api('search?'+new URLSearchParams({q,sort:'recent',limit:3}))
      const fresh=latest.items.filter(x=>!shelf.read?.[x.id])
      area.insertAdjacentHTML('beforeend',fresh.map(x=>row(x)).join('') || '<p>最近三条没有未读内容。</p>')
    } catch {area.insertAdjacentHTML('beforeend','<p>追踪暂不可用，可打开检索。</p>')}
  }
}

async function list() {
  select(browse==='wiki'?'wiki':'articles')
  const sort=params.get('sort')==='recent'?'recent':'rank'
  const offset = Math.max(0,Number.parseInt(params.get('offset'))||0)
  const url = (source,start=0,order=sort) => escape(path({browse:source,q:query,offset:start,sort:order}))
  const result = await api('search?'+new URLSearchParams({q:query,source:browse,offset,sort}))
  document.title = (query||(browse==='wiki'?'Wiki':'文章库'))+' · VitaX'
  const filters = {articles:'全部文章',wechat:'微信',rss:'RSS',wiki:'Wiki'}
  main.innerHTML = `<div class="columns"><section><div class="eyebrow">${query?'检索结果':'知识库'}</div>
    <h1>${escape(query || (browse==='wiki'?'Wiki':'文章库'))}</h1>
    <div class="tabs">${query && browse==='articles'?'<button id="follow"></button>':''}${Object.entries(filters).map(([id,name])=>`<a href="${url(id)}" class="${browse===id?'active':''}">${name}</a>`).join('')}</div>
    ${query && browse!=='wiki'?`<div class="sort"><a aria-pressed="${sort==='rank'}" href="${url(browse,0,'rank')}">相关度</a> · <a aria-pressed="${sort==='recent'}" href="${url(browse,0,'recent')}">最新优先</a></div>`:''}
    ${result.items.map(x=>row(x)).join('') || '<p class="empty">没有匹配内容。试试减少关键词，或切换来源。</p>'}
    <div class="paging">${offset?`<a href="${url(browse,Math.max(0,offset-10))}">← 上一页</a>`:''}
    ${result.more?`<a href="${url(browse,offset+10)}">下一页 →</a>`:''}</div></section>
    <aside><div class="sidehead">${result.wikis.length?'相关 Wiki':'工程问题'}</div>
    ${result.wikis.map(related).join('') || ['Claude Code 验证','RAG reranking','KV cache 量化','MCP 提示注入'].map(q=>`<a class="related" href="${escape(path({q}))}">${q} ↗</a>`).join('')}</aside></div>`
  if (query) highlight(all('.result p, .result h2, .original'),query)
  const follow=$('#follow')
  if (follow) {
    shelf.watch ||= []
    const update=()=>{follow.textContent=shelf.watch.includes(query)?'✓ 已追踪':'+ 追踪到早读'}
    update()
    follow.onclick=()=>{
      if (shelf.watch.includes(query)) shelf.watch=shelf.watch.filter(q=>q!==query)
      else if (shelf.watch.length>=3) return toast('早读最多追踪三个问题，可先取消一个。')
      else shelf.watch.push(query)
      persist()
      update()
    }
  }
}
function saved() {
  select('saved')
  document.title='工作台 · VitaX'
  const items=Object.values(shelf.saved || {}).reverse()
  const clips=shelf.clips || []
  const follows=shelf.watch || []
  const clipUrl=x=>path(x.args)
  main.innerHTML=`<div class="columns workspace"><section>
    <div class="eyebrow">本机浏览器</div>
    <div class="heading"><h1>我的工作台</h1>${items.length || clips.length?'<button class="action" id="export">导出 Markdown ↓</button>':''}</div>
    <div class="sidehead">收藏文章 <small>${items.length} 篇</small></div>
    ${items.length ? items.map(x=>row(x)).join('') : '<p class="empty">点击文章右侧的书签，在这里继续阅读。 <a href="/?browse=articles">去文章库 →</a></p>'}
    <div class="sidehead">笔记摘录 <small>${clips.length} 条</small></div>
    ${clips.map((x,i)=>`<div class="clip"><a href="${escape(clipUrl(x))}"><blockquote>${escape(x.text)}</blockquote>${escape(x.title)} · ${escape(x.args.view)} ↗</a><button data-remove="${i}">移除</button></div>`).join('')||'<p class="empty">阅读时选中一段文字，点击「摘录」即可保存。</p>'}
    </section><aside><div class="sidehead">我的追踪 <small>${follows.length} / 3</small></div>
    ${follows.map(q=>`<a class="related" href="${escape(path({q}))}">${escape(q)}</a>`).join('')||'<p class="empty">搜索后点击「追踪到早读」，首页会显示相关更新。</p>'}
    <a class="more" href="/">回到早读 →</a></aside></div>`
  for (const b of all('[data-remove]')) b.onclick=()=>{
    clips.splice(Number(b.dataset.remove),1)
    persist()
    saved()
  }
  if (items.length || clips.length) $('#export').onclick=()=>{
    const label=t=>t.replace(/[\[\]\n]/g,' ')
    const bookmarks=items.map(x=>'- ['+label(x.title)+']('+location.origin+path({id:x.id})+')')
    const notes=clips.map(x=>'> '+x.text.replace(/\n/g,'\n> ')+'\n\n['+label(x.title)+' · '+x.args.view+']('+location.origin+clipUrl(x)+')')
    const text=[...bookmarks,...notes].join('\n\n')
    const a=document.createElement('a')
    a.download='VitaX.md'
    a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown'}))
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  }
}
function zoom(img) {
  $('#zoom img').src=img.src
  $('#zoom img').alt=img.alt
  $('#zoom').showModal()
}
function trackProgress(article) {
  const line=document.createElement('progress')
  line.setAttribute('aria-label','阅读进度')
  document.body.append(line)
  const update=()=>{
    const rect=article.getBoundingClientRect()
    line.value=Math.min(1,Math.max(0,(innerHeight-rect.top)/Math.max(rect.height,1)))
  }
  window.addEventListener('scroll',update,{passive:true})
  new ResizeObserver(update).observe(article)
  update()
}
function alignReading(dual) {
  const body=$('#body')
  body.classList.remove('paired')
  $('#alignment').textContent=''
  if(!dual) return
  const [a,b]=all('#body .content').map(el=>[...el.children])
  // A missing image, heading or code block can shift every later pair.
  if(a.length!==b.length || a.some((el,i)=>el.tagName!==b[i].tagName)) {
    $('#alignment').textContent='原译文结构不同，可分别滚动核对。'
    return
  }
  body.classList.add('paired')
  for(const [i,el] of a.entries()) {
    el.style.gridArea=`${i+2} / 1`
    b[i].style.gridArea=`${i+2} / 2`
    el.style.order=String(i*2+2)
    b[i].style.order=String(i*2+3)
  }
  $('#alignment').textContent='按排版块对照'
}
function outline() {
  const headings=all('#body .prose:first-child .content :is(h1,h2,h3)').filter(h=>h.textContent.trim())
  const nav=$('#toc')
  nav.hidden=headings.length<2
  nav.replaceChildren()
  if(nav.hidden) return
  const title=document.createElement('h3')
  title.textContent='文章目录'
  nav.append(title)
  for(const h of headings) {
    const b=document.createElement('button')
    b.textContent=h.textContent
    b.onclick=()=>h.scrollIntoView({block:'start'})
    nav.append(b)
  }
}

async function digest(slug) {
  select('digest')
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) throw Error('文摘地址无效。')
  const url=slug==='latest'?'/digest/home.html':'/digest/'+slug+'/'
  const response=await fetch(url,{signal:AbortSignal.timeout(15000)})
  if(!response.ok) throw Error('本期文摘暂时无法读取。')
  const match=(await response.text()).match(/<script[^>]+id="edition-data"[^>]*>([\s\S]+?)<\/script>/)
  if (!match) throw Error('文摘已更新，请刷新。')
  const {issue,issues,nodes,sources,edges}=JSON.parse(match[1])
  const ids=issue.entities.filter(id=>Object.hasOwn(nodes,id))
  const relations=edges.filter(e=>issue.edges.includes(e.id) && ids.includes(e.from) && ids.includes(e.to))
  const sourceIds=issue.sources.filter(id=>Object.hasOwn(sources,id))
  function link(id) {
    const s=sources[id]
    const article=s.article.match(/^\/library\/(wechat|rss)\/(\d+)$/)
    if(!article) return ''
    const href=path({id:article[1]+'-'+article[2],passage:s.quote||'',view:'原文',issue:issue.slug})
    return `<a class="related" href="${escape(href)}"><small>${escape(s.role)}</small><strong>${escape(s.title)}</strong>${s.quote?`<q>${escape(s.quote)}</q>`:''}</a>`
  }
  function inline(text) {
    return escape(text).replace(/\[\[([a-z0-9-]+)\|([^\]]+)\]\]/gi,(_,id,label)=>
      ids.includes(id)?`<button class="term" data-node="${id}">${label}</button>`:label)
  }
  function section(s,i) {
    const steps=s.steps?.map(v=>`<li><b>${escape(v.label)}</b>　${escape(v.action)}<br>${escape(v.result)}</li>`).join('')
    const f=s.figure
    const image=f && /^\/static\/img\/[\w.-]+\/[\w.-]+$/.test(f.path)?
      `<figure><button class="enlarge" aria-label="放大插图"><img loading="lazy" src="${escape(f.path)}" alt="${escape(f.alt)}"></button><figcaption>${escape(f.caption)}</figcaption></figure>`:''
    return `<section id="part-${i}"><h2>${escape(s.title)}</h2>
      ${s.paragraphs.map((p,j)=>`<p>${inline(p.text)}${(p.refs||[]).filter(id=>sourceIds.includes(id)).map(id=>{
        const n=sourceIds.indexOf(id)+1
        return `<sup><a href="#ref-${n}" aria-label="查看来源 ${n}">[${n}]</a></sup>`
      }).join('')}</p>${!j && steps?`<ol>${steps}</ol>`:''}`).join('')}
      ${image}</section>`
  }
  document.title=issue.title+' · VitaX Digest'
  main.innerHTML=`<div class="feature">
    <div class="feature-hero">${illustration(issue.date)}
      <div class="issue-label"><b>VitaX <em>Digest</em></b><time>${escape(issue.date)}</time></div>
      <h1>${escape(issue.title)}</h1><p>${escape(issue.dek)}</p>
      <div class="feature-links"><a href="#story">开始阅读 ↓</a>${ids.length?'<a href="#network">本期图谱 ↘</a>':''}<a href="#archive">往期文摘</a></div>
    </div>
    <div class="story-layout" id="story">
      <div class="content story">${issue.sections.map(section).join('')}
      <h2>原始材料</h2>${sourceIds.map((id,i)=>`<div class="source" id="ref-${i+1}"><b>[${i+1}]</b>${link(id)}</div>`).join('')}</div>
      <aside><nav class="outline" aria-label="本期目录"><h3>本期目录</h3>
      ${issue.sections.map((s,i)=>`<a href="#part-${i}">${escape(s.title)}</a>`).join('')}
      ${ids.length?'<a href="#network">概念与关系</a>':''}<a href="#archive">往期文摘</a></nav></aside>
    </div>
    ${ids.length?`<section id="network">
      <div class="issue-label"><b>本期图谱</b><button id="fit">重置布局</button></div>
      <div class="graph-layout"><div class="map"><canvas aria-hidden="true"></canvas>
      ${ids.map(id=>`<button class="node" data-node="${escape(id)}">${escape(nodes[id].name)}</button>`).join('')}</div>
      <div id="explain" aria-live="polite"></div></div></section>`:''}
    <div id="archive"><div class="sidehead">往期文摘 <a href="/digest/">完整归档 →</a></div>
    ${issues.filter(x=>x.slug!==issue.slug).map(x=>`<a class="related" href="${escape(path({digest:x.slug}))}"><small>${escape(x.date)}</small><strong>${escape(x.title)}</strong></a>`).join('')}</div></div>`
  art()
  trackProgress($('#story'))
  for (const b of all('.enlarge')) b.onclick=()=>zoom(b.querySelector('img'))
  if(!ids.length) return
  const map=$('.map')
  const canvas=map.querySelector('canvas')
  const buttons=all('.node')
  let active=ids[0]
  function drawLines() {
    const {clientWidth:w,clientHeight:h}=map
    const ctx=canvas.getContext('2d')
    canvas.width=w*2
    canvas.height=h*2
    ctx.scale(2,2)
    for (const edge of relations) {
      const from=buttons[ids.indexOf(edge.from)],to=buttons[ids.indexOf(edge.to)]
      const selected=[edge.from,edge.to].includes(active)
      ctx.strokeStyle=selected?'#ecb568':'#536465'
      ctx.lineWidth=selected?1.8:1
      ctx.beginPath()
      ctx.moveTo(from.offsetLeft+from.offsetWidth/2,from.offsetTop+from.offsetHeight/2)
      ctx.lineTo(to.offsetLeft+to.offsetWidth/2,to.offsetTop+to.offsetHeight/2)
      ctx.stroke()
    }
  }
  function move(b,x,y) {
    b.style.left=Math.max(0,Math.min(map.clientWidth-b.offsetWidth,x-b.offsetWidth/2))+'px'
    b.style.top=Math.max(0,Math.min(map.clientHeight-b.offsetHeight,y-b.offsetHeight/2))+'px'
  }
  function fit() {
    const narrow=map.clientWidth<480
    buttons.forEach((b,i)=>{
      const t=2*Math.PI*i/ids.length-Math.PI/2
      const x=narrow ? .23+.54*(i%2) : .5+.36*Math.cos(t)
      const y=narrow ? (.5+Math.floor(i/2))/Math.ceil(ids.length/2) : .5+.37*Math.sin(t)
      move(b,x*map.clientWidth,y*map.clientHeight)
    })
    drawLines()
  }
  function inspect(id) {
    active=id
    const node=nodes[id]
    const nearby=relations.filter(edge=>[edge.from,edge.to].includes(id))
    for(const b of buttons) b.setAttribute('aria-pressed',String(b.dataset.node===id))
    const refs=[...(node.refs||[]),...nearby.flatMap(e=>e.refs||[])]
    // The publisher creates a Wiki entry only when a literal source quote exists.
    const hasWiki=node.wiki && refs.some(id=>sources[id]?.quote)
    const sourcesFor=refs=>(refs||[]).filter(r=>Object.hasOwn(sources,r)).map(link).join('')
    $('#explain').innerHTML=`<h3>${escape(node.name)}</h3><p>${escape(node.definition)}</p>
      <a class="wiki-link" href="${escape(path(hasWiki?{id:node.wiki}:{q:node.name}))}">${hasWiki?'查看 Wiki':'检索相关文章'} ↗</a>
      ${nearby.map(e=>`<details><summary>${escape(nodes[e.from].name)} · ${escape(e.label)} · ${escape(nodes[e.to].name)}</summary>
      <p>${escape(e.explanation)}</p>${sourcesFor(e.refs)}</details>`).join('')}
      ${!nearby.length?sourcesFor(node.refs):''}`
    drawLines()
  }
  for (const b of all('[data-node]')) {
    b.onclick=()=>{
      inspect(b.dataset.node)
      if (b.classList.contains('term')) $('#network').scrollIntoView()
    }
    if (!b.classList.contains('node')) continue
    b.onpointerdown=e=>b.setPointerCapture(e.pointerId)
    b.onpointermove=e=>{
      if(!b.hasPointerCapture(e.pointerId)) return
      const rect=map.getBoundingClientRect()
      move(b,e.clientX-rect.left,e.clientY-rect.top)
      drawLines()
    }
  }
  new ResizeObserver(fit).observe(map)
  $('#fit').onclick=fit
  fit()
  inspect(active)
  if(['#network','#story','#archive'].includes(location.hash)) $(location.hash)?.scrollIntoView()
}

function highlight(roots, q) {
  const words=q.split(/\s+/).filter(Boolean).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  if (!words.length || q.length>128) return []
  const pattern=new RegExp('('+words.join('|')+')','ig')
  const found=[]
  for (const root of roots) {
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
    const nodes=[]
    while(walker.nextNode()) nodes.push(walker.currentNode)
    for (const node of nodes) {
      if (found.length>=300) return found
      const parts=node.data.split(pattern)
      if (parts.length===1) continue
      node.replaceWith(...parts.map((text,i)=>{
        if (i%2===0) return text
        const mark=document.createElement('mark')
        mark.textContent=text
        found.push(mark)
        return mark
      }))
    }
  }
  return found
}
function locate(node) {
  $('.focused')?.classList.remove('focused')
  node.classList.add('focused')
  node.scrollIntoView({block:'center'})
}
function reading(x) {
  const wiki = x.source==='wiki'
  select(wiki?'wiki':'articles')
  const back=new URLSearchParams()
  for (const k of ['q','browse','offset','sort']) if(params.has(k)) back.set(k,params.get(k))
  const returning=params.get('issue')
  const backUrl=returning?path({digest:returning}):back.size?path(back):'/'
  if (params.has('rev') && params.get('rev')!==x.versions[params.get('view')]) {
    main.innerHTML=`<p>这份内容已更新。为避免误引，请重新定位原段。</p><a class="more" href="${escape(path({id:x.id}))}">查看当前版本 →</a>`
    return
  }
  const views={'原文':x.body_html,'译文':x.body_translated_html,'整理稿':x.body_rewritten_html}
  if (x.body_translated_html) views['双语对照']=true
  let view = params.get('view')
  if (!Object.hasOwn(views,view) || !views[view] || x.quote) view='原文'
  const canonical = wiki ? '/wiki/'+encodeURIComponent(key) : x.url
  const external = wiki || /^https?:\/\//i.test(canonical)
  const linked = x.links.map(related).join('')
  const edges = (x.edges || []).map(e=>`<div class="edge">
    <a href="${escape(path({q:e.lhs}))}">${escape(e.lhs)}</a> <small>${escape(e.verb)}</small> <a href="${escape(path({q:e.rhs}))}">${escape(e.rhs)}</a>
    <a class="proof" href="${escape(path({id:key,evidence:e.evidence}))}">核对原句 ↗</a></div>`).join('')
  document.title = title(x)+' · VitaX'
  main.innerHTML = `<div class="reader"><a class="back" href="${escape(backUrl)}">← ${returning?'返回文摘':query?'检索结果':back.size?'返回列表':'早读'}</a>
    <div class="meta">${escape(label(x))}　${escape(dateText(x))}${x.captured && (x.updated||x.published)?'　·　'+escape(x.captured)+' 收录':''}</div>
    <div class="heading"><h1>${escape(title(x))}</h1>${saveButton(x)}</div>
    ${title(x)!==x.title?`<div class="original">${escape(x.title)}</div>`:''}
    <div class="toolbar"><div class="tabs">${wiki?'':Object.keys(views).filter(v=>views[v]).map(v=>`<button data-view="${v}">${v}</button>`).join('')}</div>
    <div class="tools">${external?`<a href="${escape(canonical)}" target="_blank" rel="noopener noreferrer">${wiki?'Wiki 详情':'原始来源'} ↗</a>`:''}
    <button id="font" title="切换正文字号" aria-label="切换正文字号">Aa</button>
    <button id="clip" title="选中文字后保存到工作台">摘录</button><button id="cite">复制引用</button><button id="read">${shelf.read?.[key]?'✓ 已读':'标为已读'}</button></div></div>
    <div id="alignment"></div><div id="jump"></div><div id="assets"></div><div id="page"><div id="body"></div><aside><nav class="outline" id="toc" aria-label="文章目录" hidden></nav>
    ${linked?`<div class="sidehead">${wiki?'回到原文':'关联 Wiki'}</div>${linked}`:''}
    ${edges?`<div class="sidehead">文中关系</div>${edges}`:''}
    ${x.copies?.length?`<details><summary>其他收录版本 · ${x.copies.length}</summary>${x.copies.map(c=>`<a class="related" href="${escape(path({id:c.id}))}">${escape(c.captured)} · ${escape(c.title)} ↗</a>`).join('')}</details>`:''}</aside></div></div>`
  $('#read').onclick=()=>toggleRead(key)
  const sizes=[17,19,21]
  const adjust=()=>{
    const size=sizes.includes(shelf.font)?shelf.font:sizes[0]
    $('#body').style.setProperty('--reading-size',size+'px')
    $('#font').title='正文字号 '+size+'px，点击切换'
  }
  $('#font').onclick=()=>{
    shelf.font=sizes[(sizes.indexOf(shelf.font || 17)+1)%sizes.length]
    adjust()
    persist()
  }
  adjust()
  trackProgress($('#body'))
  let blocks, active
  function render() {
    active=null
    $('#jump').replaceChildren()
    for(const b of all('[data-view]')) b.setAttribute('aria-pressed',String(b.dataset.view===view))
    const dual=view==='双语对照'
    $('#page').classList.toggle('dual',dual)
    $('#body').replaceChildren()
    for (const v of dual?['原文','译文']:[view]) {
      const section=document.createElement('section')
      section.className='prose'
      section.dataset.view=v
      if (!wiki) {
        const note=document.createElement('div')
        note.className='meta'
        note.textContent=v+'　/　'+language(v==='译文'?x.translated_lang:x.lang)
        section.append(note)
      }
      const content=document.createElement('div')
      content.className='content'
      // Only HTML returned by VitaX's allow-list Markdown renderer enters the page.
      content.innerHTML=views[v]
      for(const img of content.querySelectorAll('img')){
        img.loading='lazy'
        img.tabIndex=0
        img.alt ||= '文中插图'
        img.onerror=()=>{img.alt='插图加载失败，请查看原始来源'}
        img.onclick=()=>zoom(img)
        img.onkeydown=e=>{if(e.key==='Enter') img.click()}
      }
      for(const a of content.querySelectorAll('a')) {
        const edition=a.getAttribute('href')?.match(/^\/digest\/([a-z0-9-]+)\/$/)
        if(edition) a.href=path({digest:edition[1]})
        const doc=a.getAttribute('href')?.match(/^\/library\/(wechat|rss)\/(\d+)$/)
        if(doc && x.links.some(link=>link.id===doc[1]+'-'+doc[2])) a.href=path({id:doc[1]+'-'+doc[2]})
        else if (a.origin!==location.origin) {a.target='_blank'; a.rel='noopener noreferrer'}
      }
      section.append(content)
      $('#body').append(section)
    }
    blocks=all('#body .content > *')
    alignReading(dual)
    outline()
    $('#assets').replaceChildren()
    if (view==='译文' || view==='整理稿') {
      const original=document.createElement('template')
      original.innerHTML=views['原文']
      const pictureSet=new Set(all('.content img').map(i=>i.getAttribute('src')))
      const codeSet=new Set(all('.content pre').map(i=>i.textContent))
      const missingImages=[...original.content.querySelectorAll('img')].filter(i=>!pictureSet.has(i.getAttribute('src')))
      const changedCode=[...original.content.querySelectorAll('pre')].filter(i=>!codeSet.has(i.textContent))
      if (missingImages.length || changedCode.length) {
        const panel=document.createElement('details')
        panel.className='content'
        const heading=document.createElement('summary')
        heading.textContent=`核对原文 · ${missingImages.length} 张未匹配插图，${changedCode.length} 处代码块有差异`
        panel.append(heading)
        for (const node of original.content.querySelectorAll('img,pre')) {
          if (missingImages.includes(node)) {
            node.loading='lazy'
            node.alt ||= '原文插图'
            node.tabIndex=0
            node.onclick=()=>zoom(node)
            node.onkeydown=e=>{if(e.key==='Enter') node.click()}
            panel.append(node)
          }
          if (changedCode.includes(node)) panel.append(node)
        }
        $('#assets').append(panel)
      }
    }
    if (x.quote && view==='原文') {
      const tmp=document.createElement('div')
      tmp.innerHTML=x.quote_html
      const needle=clean(tmp.innerText || tmp.textContent)
      active=blocks.find(el=>needle.length>0 && clean(el.innerText).includes(needle))
      $('#jump').innerHTML=`<details open><summary>已核对原文 · ${active?'对应段落':'原始摘录，排版后无法精确定位'}</summary><blockquote>${escape(x.quote)}</blockquote></details>`
      if(active) { active.classList.add('focused'); $('#jump').insertAdjacentHTML('beforeend','<button id="goto">跳至原段 ↓</button>'); $('#goto').onclick=()=>locate(active) }
    } else if (params.get('passage') && view==='原文') {
      const needle=clean(params.get('passage'))
      active=blocks.find(el=>needle && clean(el.innerText).includes(needle))
      if(active) locate(active)
      else $('#jump').textContent='当前排版无法定位这处摘录，请核对原始来源。'
    } else if(params.has('p')) {
      const target=blocks[Number(params.get('p'))]
      if(target && params.get('view')===view) {active=target;locate(target)}
    } else if(query) {
      const marks=highlight(all('#body .content'),query)
      let n=-1
      $('#jump').innerHTML=marks.length?'<button id="next">下一处命中 ↓</button>':'当前版本未直接命中，可切换原文、译文或整理稿。'
      if (marks.length) {
        $('#next').onclick=()=>{
          n=(n+1)%marks.length
          active=marks[n].closest('.content > *')
          locate(marks[n])
          $('#next').textContent=`下一处命中　${n+1}/${marks.length} ↓`
        }
        active=marks[0].closest('.content > *')
      }
    }
  }
  for (const a of all('.proof')) a.onclick=async event=>{
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const id=new URL(a.href).searchParams.get('evidence')
    try {
      const source=await api('item/'+encodeURIComponent(key)+'?'+new URLSearchParams({evidence:id,snapshot:x.snapshot}))
      params.set('evidence',id)
      x.quote=source.quote
      x.quote_html=source.quote_html
      view='原文'
      render()
      if (active) locate(active)
      else $('#jump').scrollIntoView()
    } catch (error) {toast(error.message)}
  }
  for(const b of all('[data-view]')) b.onclick=()=>{view=b.dataset.view;render()}
  for(const b of all('#cite,#clip')) b.onmousedown=e=>e.preventDefault()
  async function quote(save) {
    const sel=getSelection()
    const selected=sel.rangeCount && !sel.isCollapsed && $('#body').contains(sel.anchorNode) && $('#body').contains(sel.focusNode)
    if (selected && !all('.prose').some(el=>el.contains(sel.anchorNode) && el.contains(sel.focusNode))) {
      return toast('请在同一份原文或译文内选择摘录')
    }
    const start=selected?sel.getRangeAt(0).startContainer:null
    const block=selected?blocks.find(el=>el.contains(start)):active
    const pane=block?.closest('.prose') || $('#body .prose')
    const kind=pane.dataset.view
    const args={id:key,view:kind,rev:x.versions[kind]}
    if (block) args.p=[...pane.querySelectorAll('.content > *')].indexOf(block)
    const proof=x.quote && view==='原文' && !selected
    if(proof) args.evidence=params.get('evidence')
    const excerpt=selected?sel.toString():proof?x.quote:block?.innerText || ''
    if (save) {
      if (!selected || !block) return toast('先选中要保存的一段正文。')
      shelf.clips ||= []
      if (shelf.clips.some(n=>n.args.id===key && n.args.view===kind && n.text===excerpt)) return toast('这条摘录已在工作台中。')
      shelf.clips.unshift({args,title:title(x),text:excerpt})
      if (persist()) toast('摘录已存入工作台')
      return
    }
    const origin=external?'\n[来源]('+new URL(canonical,location.origin).href+')':''
    const labelKind=wiki?'Wiki':kind
    const markdown=(excerpt?'> '+excerpt.trim().replace(/\n/g,'\n> ')+'\n\n':'')+
      '['+title(x).replace(/[\[\]\n]/g,' ')+' · '+labelKind+']('+location.origin+path(args)+')'+origin
    try { await navigator.clipboard.writeText(markdown); toast(excerpt?'已复制摘录、出处和回链':'已复制出处和回链。可选中文字复制摘录。') }
    catch { window.prompt('复制 Markdown 引用',markdown) }
  }
  $('#cite').onclick=()=>quote(false)
  $('#clip').onclick=()=>quote(true)
  render()
}
$('#zoom button').onclick=()=>$('#zoom').close()
main.addEventListener('click',e=>{
  const tick=e.target.closest('.tick')
  if (tick) return toggleRead(tick.closest('.result').dataset.id)
  const b=e.target.closest('.save')
  if(!b) return
  const id=b.dataset.key
  shelf.saved ||= {}
  const remove=!!shelf.saved[id]
  if(remove) delete shelf.saved[id]
  else shelf.saved[id]={id,title:b.dataset.title,source:'saved',summary:''}
  persist()
  updateCount()
  b.setAttribute('aria-pressed',String(!remove))
  b.title=remove?'收藏':'取消收藏'
  b.setAttribute('aria-label',b.title+' · '+b.dataset.title)
  if(params.has('saved')) saved()
})
try {
  if (key) reading(await api('item/'+encodeURIComponent(key)+'?'+new URLSearchParams({evidence:params.get('evidence')||'',snapshot:params.get('snapshot')||''})))
  else if (params.has('digest')) await digest(params.get('digest'))
  else if (params.has('saved')) saved()
  else if (params.has('browse') || params.has('q')) await list()
  else await home()
} catch(e) {
  main.innerHTML=`<p>${escape(e.message)}</p><a href="/">返回早读</a>　<a href="/library">打开原版文章库 →</a>`
} finally {
  main.setAttribute('aria-busy','false')
}
