// Run with Electron in a fresh HANUL_TEST_USER_DATA directory.
const { app, BrowserWindow } = require('electron')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
app.setPath('userData', process.env.HANUL_TEST_USER_DATA)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show:false, webPreferences:{ backgroundThrottling:false } })
  const wc = win.webContents
  let external = 0
  wc.session.webRequest.onBeforeRequest({ urls:['https://example.invalid/*'] }, (_,done) => { external++; done({ cancel:true }) })
  await win.loadFile(require('node:path').resolve('src/renderer/index.html'))
  const mock = readFileSync('../design/mockup-addon-cards.html','utf8')
  const filter = mock.match(/filter: url.*;/)[0]
  const border = mock.match(/border-image: url.*;/)[0]
  await wc.executeJavaScript(`window.api={
    onScheduleChanged:()=>()=>{},onAddonsChanged:()=>()=>{},
    invoke:async channel=>channel==='addons.list'?{items:[{id:'id',kind:'prompt',content:'hello',name:'Test',description:'',icon:'X',uses:{scripts:[],web:[],mcp:[]}}],broken:[]}:{pendingNotices:[],notices:[]}
  };void 0`)
  const code = require('esbuild').buildSync({
    stdin:{ resolveDir:process.cwd(), loader:'tsx', contents:`
      import {createRoot} from 'react-dom/client'
      import {Card} from './src/renderer/src/addons/Card'
      import './src/renderer/src/addons/addons.css'
      import {ScheduleTools} from './src/renderer/src/schedule/MiniSchedule'
      import {initI18n} from './src/shared/i18n'
      import './src/renderer/src/components/explorer.css'
      window.renderMini=async()=>{
        await initI18n('ko')
        const panel=document.createElement('div')
        panel.style.width='220px'
        document.body.append(panel)
        createRoot(panel).render(<ScheduleTools mini panel="addons" onPanel={()=>{}} onAddonInput={(text,make)=>window.added=make}/>)
      }
      window.violations=[]
      document.addEventListener('securitypolicyviolation', e=>violations.push(e.blockedURI))
      document.body.style.cssText='margin:0;width:180px;--fg:black;--bg-soft:white'
      document.body.insertAdjacentHTML('beforeend','<div style="height:10px;background:url(https://example.invalid/a)"></div>')
      createRoot(document.querySelector('#root')).render(<div className="addons-grid">{[
        '.card{border:3px solid red;'+`+JSON.stringify(filter)+`+'}',
        '.card{border:7px solid transparent;'+`+JSON.stringify(border)+`+'}',
        '.card{border-radius:14px;corner-shape:scoop}.name{display:none}',
        '@import "https://example.invalid/import"; @font-face{font-family:probe;src:url(https://example.invalid/font)} :host{position:fixed;inset:0;z-index:999999;width:9999px;height:9999px}.card{font-family:probe;background-image:image-set("https://example.invalid/set" 1x)}.icon{background:url(https://example.invalid/icon)}'
      ].map((css,i)=><div key={i} style={{gridColumn:'span 2'}}><Card item={{name:'test',icon:'X',kind:'prompt',content:'body',card:{columns:2,css}}}/></div>)}</div>)
    ` }, alias:{'@shared':require('node:path').resolve('src/shared')}, jsx:'automatic', bundle:true,write:false,outfile:'probe.js',define:{'process.env.NODE_ENV':'"production"'}
  }).outputFiles
  await wc.insertCSS(code.find(f=>f.path.endsWith('.css')).text)
  await wc.executeJavaScript(code.find(f=>f.path.endsWith('.js')).text)
  const result = await wc.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const styles=[...document.querySelectorAll('.addon-clip>div')].map(e=>getComputedStyle(e.shadowRoot.querySelector('button')))
    resolve([styles[0]?.filter,styles[1]?.borderImageSource,styles[2]?.cornerShape,violations,document.body.scrollWidth])
  })))`)
  const first = (await wc.capturePage()).toBitmap()
  const blue = first.filter((b,i) => i%4===0 && b-first[i+2]>30).length
  assert.ok(blue>10, 'SVG border painted')
  const theme = await wc.executeJavaScript(`new Promise(resolve=>{
    const el=document.querySelector('.addon-clip>div').shadowRoot.querySelector('button')
    el.style.filter='none'
    document.body.style.setProperty('--fg','white')
    document.body.style.setProperty('--bg-soft','black')
    requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(getComputedStyle(el).backgroundColor)))
  })`)
  assert.equal(theme,'rgb(0, 0, 0)')
  const second = (await wc.capturePage()).toBitmap()
  const red = (a,i)=>a[i+2]>180 && a[i]<80
  const changed = first.filter((_,i)=>i%4===0 && red(first,i)!==red(second,i)).length
  console.log({ blue, changed, theme, corner:result[2], violations:result[3], width:result[4] })
  assert.ok(changed>10, 'SVG filter changes red border pixels')
  assert.match(result[0],/data:image/)
  assert.match(result[1],/data:image/)
  assert.ok(result[3].some(x=>x.includes('example.invalid')))
  assert.equal(external,0)
  assert.equal(result[4],180)
  assert.ok(await wc.executeJavaScript(`(()=>{const el=document.querySelectorAll('.addon-clip')[3],r=el.getBoundingClientRect();return !el.contains(document.elementFromPoint(r.left-5,r.top+4)) && !el.contains(document.elementFromPoint(r.right+4,r.top+3))})()`))
  for(const path of ['set','icon']) assert.ok(result[3].includes('https://example.invalid/'+path),path)
  await wc.executeJavaScript('renderMini()')
  const mini = await wc.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const panel=document.querySelector('.mini-schedule .addons-panel')
    const buttons=panel?.querySelectorAll('.advanced-explorer-tools button')
    buttons?.[0]?.click()
    resolve([buttons?.length,panel?.querySelectorAll('.addon-slot').length,window.added,panel?.scrollWidth,panel?.clientWidth])
  }))))`)
  console.log({mini})
  assert.deepEqual(mini.slice(0,3),[4,1,true])
  assert.ok(mini[3]<=mini[4])
  app.exit(0)
}).catch(e=>{ console.error(e); app.exit(1) })
