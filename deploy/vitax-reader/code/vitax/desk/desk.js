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
  shelf = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}
} catch {}
let timer
function toast(message) {
  $('#notice').textContent = message
  clearTimeout(timer)
  timer = setTimeout(()=> $('#notice').textContent='', 2800)
}
function persist() {
  try { localStorage.setItem(storageKey,JSON.stringify(shelf)) }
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
$('input').value = query
document.addEventListener('keydown', e => {
  if (e.key==='/' && !e.ctrlKey && !e.metaKey && e.target.tagName!=='INPUT') {
    e.preventDefault()
    $('input').focus()
  }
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
  const args = {id:x.id}
  if (query) args.q=query
  if (x.match) args.view=x.match
  const headline = lead && x.reason ? x.reason : title(x)
  const sub = lead && x.reason ? x.title : x.source==='rss' && x.title_translated ? x.title : ''
  return `<article class="result ${lead?'lead':''}">
    <div><div class="meta">${escape(label(x))}${x.minutes ? '　·　'+escape(dateText(x))+'　·　<span>约 '+x.minutes+' 分钟</span>':''}${x.translation?'　·　双语':''}${x.versions_count>1?'　·　'+x.versions_count+' 次收录':''}${shelf.read?.[x.id]?'　✓ 已读':''}</div>
    <h2><a href="${escape(path(args))}">${escape(headline)}</a></h2>
    ${sub?`<div class="original">${escape(sub)}</div>`:''}
    ${lead?'':`<p>${x.match?`<b>${escape(x.match)} · </b>`:''}${escape(x.summary)}</p>`}
    </div>${saveButton(x)}</article>`
}
function related(x) {
  const args = {id:x.id}
  if (x.evidence) args.evidence=x.evidence
  return `<a class="related" href="${escape(path(args))}"><strong>${escape(title(x))} ↗</strong>
    ${x.n?`<small>${x.n} 篇关联原文</small>`:''}${x.quote?`<small>${escape(x.quote)}</small>`:''}</a>`
}
async function home() {
  select('today')
  const d = await api('today')
  const [date,headline,slug,dek] = d.digest
  const count = d.items.filter(x=>shelf.read?.[x.id]).length
  main.innerHTML = `<div class="columns">
    <section><div class="eyebrow">${escape(d.date)}　/　最近 7 天</div>
    <h1>十分钟早读</h1>
    <div class="strip"><span>${d.items.length} 篇　·　预计 ${d.minutes} 分钟</span><span>已读 ${count} / ${d.items.length}</span></div>
    ${d.items.map(x=>row(x,true)).join('') || '<p>近七天没有符合时长的文章。可从文章库继续探索。</p>'}
    <a class="more" href="/?browse=articles">浏览 ${d.total.toLocaleString()} 组文章 →</a>
    <div id="watch"></div></section>
    <aside><a class="edition" href="/digest/${encodeURIComponent(slug)}/"><div>VitaX Digest　·　${escape(date)}</div>
    <h2>${escape(headline)}</h2><p>${escape(dek)}</p><strong>读本期文摘 ↗</strong></a>
    <div class="sidehead">相关主题 <a href="/?browse=wiki">全部 Wiki →</a></div>
    ${d.topics.slice(0,3).map(related).join('')}</aside></div>`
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
  const offset = Math.max(0,Number.parseInt(params.get('offset'))||0)
  const url = (source,start=0) => escape(path({browse:source,q:query,offset:start}))
  const result = await api('search?'+new URLSearchParams({q:query,source:browse,offset}))
  document.title = (query||'文章库')+' · VitaX'
  const filters = {articles:'全部文章',wechat:'微信',rss:'RSS',wiki:'Wiki'}
  main.innerHTML = `<div class="columns"><section><div class="eyebrow">${query?'检索结果':'知识库'}</div>
    <h1>${escape(query || (browse==='wiki'?'Wiki':'文章库'))}</h1>
    <div class="tabs">${query && browse==='articles'?'<button id="follow"></button>':''}${Object.entries(filters).map(([id,name])=>`<a href="${url(id)}" class="${browse===id?'active':''}">${name}</a>`).join('')}</div>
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
  const items = Object.values(shelf.saved || {}).reverse()
  main.innerHTML = `<section class="narrow"><h1>收藏</h1>
    ${items.length ? items.map(x=>row(x)).join('') : '<p>点击文章右侧的书签，保存在本机浏览器。</p><a href="/">回到早读 →</a>'}
    ${items.length?'<button class="action" id="export">导出 Markdown</button>':''}</section>`
  if (items.length) $('#export').onclick=()=>{
    const text=items.map(x=>'- ['+x.title.replace(/[\[\]\n]/g,' ')+']('+location.origin+path({id:x.id})+')').join('\n')
    const a=document.createElement('a')
    a.download='VitaX.md'
    a.href=URL.createObjectURL(new Blob([text],{type:'text/markdown'}))
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  }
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
  main.innerHTML = `<div class="reader"><a class="back" href="${query?escape(path({q:query})):'/'}">← ${query?'检索结果':'早读'}</a>
    <div class="meta">${escape(label(x))}　${escape(dateText(x))}${x.captured && (x.updated||x.published)?'　·　'+escape(x.captured)+' 收录':''}</div>
    <div class="heading"><h1>${escape(title(x))}</h1>${saveButton(x)}</div>
    ${title(x)!==x.title?`<div class="original">${escape(x.title)}</div>`:''}
    <div class="toolbar"><div class="tabs">${wiki?'':Object.keys(views).filter(v=>views[v]).map(v=>`<button data-view="${v}">${v}</button>`).join('')}</div>
    <div class="tools">${external?`<a href="${escape(canonical)}" target="_blank" rel="noopener noreferrer">${wiki?'Wiki 详情':'原始来源'} ↗</a>`:''}
    <button id="cite">复制引用</button><button id="read">${shelf.read?.[key]?'✓ 已读':'标为已读'}</button></div></div>
    <div id="jump"></div><div id="assets"></div><div id="page"><div id="body"></div><aside>
    ${linked?`<div class="sidehead">${wiki?'回到原文':'关联 Wiki'}</div>${linked}`:''}
    ${edges?`<div class="sidehead">文中关系</div>${edges}`:''}
    ${x.copies?.length?`<details><summary>其他收录版本 · ${x.copies.length}</summary>${x.copies.map(c=>`<a class="related" href="${escape(path({id:c.id}))}">${escape(c.captured)} · ${escape(c.title)} ↗</a>`).join('')}</details>`:''}</aside></div></div>`
  $('#read').onclick=()=>{
    shelf.read ||= {}
    shelf.read[key]=!shelf.read[key]
    $('#read').textContent=shelf.read[key]?'✓ 已读':'标为已读'
    persist()
  }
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
        img.onclick=()=>{ $('#zoom img').src=img.src; $('#zoom').showModal() }
        img.onkeydown=e=>{if(e.key==='Enter') img.click()}
      }
      for(const a of content.querySelectorAll('a')) {
        const doc=a.getAttribute('href')?.match(/^\/library\/(wechat|rss)\/(\d+)$/)
        if(doc && x.links.some(link=>link.id===doc[1]+'-'+doc[2])) a.href=path({id:doc[1]+'-'+doc[2]})
        else if (a.origin!==location.origin) {a.target='_blank'; a.rel='noopener noreferrer'}
      }
      section.append(content)
      $('#body').append(section)
    }
    blocks=all('.content > *')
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
            node.onclick=()=>{ $('#zoom img').src=node.src; $('#zoom').showModal() }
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
  for(const b of all('[data-view]')) b.onclick=()=>{view=b.dataset.view;render()}
  $('#cite').onclick=async()=>{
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
    const origin=external?'\n[来源]('+new URL(canonical,location.origin).href+')':''
    const labelKind=wiki?'Wiki':kind
    const markdown=(excerpt?'> '+excerpt.trim().replace(/\n/g,'\n> ')+'\n\n':'')+
      '['+title(x).replace(/[\[\]\n]/g,' ')+' · '+labelKind+']('+location.origin+path(args)+')'+origin
    try { await navigator.clipboard.writeText(markdown); toast(excerpt?'已复制摘录、出处和回链':'已复制出处和回链。可选中文字复制摘录。') }
    catch { window.prompt('复制 Markdown 引用',markdown) }
  }
  render()
}
$('#zoom button').onclick=()=>$('#zoom').close()
main.addEventListener('click',e=>{
  const b=e.target.closest('.save')
  if(!b) return
  const id=b.dataset.key
  shelf.saved ||= {}
  const remove=!!shelf.saved[id]
  if(remove) delete shelf.saved[id]
  else shelf.saved[id]={id,title:b.dataset.title,source:'saved',summary:''}
  persist()
  b.setAttribute('aria-pressed',String(!remove))
  b.title=remove?'收藏':'取消收藏'
  b.setAttribute('aria-label',b.title+' · '+b.dataset.title)
  if(params.has('saved')) saved()
})
try {
  if (key) reading(await api('item/'+encodeURIComponent(key)+'?'+new URLSearchParams({evidence:params.get('evidence')||'',snapshot:params.get('snapshot')||''})))
  else if (params.has('saved')) saved()
  else if (params.has('browse') || params.has('q')) await list()
  else await home()
} catch(e) {
  main.innerHTML=`<p>${escape(e.message)}</p><a href="/">返回早读</a>　<a href="/library">打开原版文章库 →</a>`
} finally {
  main.setAttribute('aria-busy','false')
}
