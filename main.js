import { View, div, h_flex, v_flex, ScrollHandle, input, editor, markdown } from 'gpui-kit'
import { theme, localStorage } from 'jeg'
import { Kernel, detect, terminal, dispatch } from './bridge.js'
import { gather, parse, serialize } from './model.js'

const row = () => h_flex().min_w(0).items_center()
const col = () => v_flex().min_w(0).min_h(0)
const label = (s,color,size=12) => div().text_size(size).text_color(color).child(String(s)).truncate()
const gap = () => div().flex_1()
const short = s => s.length > 900 ? s.slice(0,900)+' …' : s

export default class Lab extends View {
  init(_,cx) {
    this.body = new ScrollHandle('notebook')
    this.nav = new ScrollHandle('navigator')
    this.books = []
    this.files = []
    this.log = []
    this.selected = new Set()
    this.serial = 0
    this.panel = 'Files'
    this.setup = true
    this.python = input('')
    this.name = input('Untitled.ipynb')
    this.job(cx,'Looking for a virtual environment',detect,(path,ctx)=>{
      const saved = localStorage.getItem('python')
      this.detected = path
      this.python.release(ctx)
      this.python = input(path || (saved?.startsWith('./') ? 'auto' : saved) || 'auto')
      this.setup = !saved || (!path && saved.startsWith("./"))
    })
  }

  // Apply asynchronous results with a fresh context for native control changes.
  job(cx,title,work,done=()=>{}) {
    if (this.busy) return
    this.busy = title
    this.message = ''
    let ready = false, value, failure
    cx.spawn(async task=>{
      try { value = await work(task) }
      catch(e) { failure = String(e) }
      ready = true
      task.notify()
    })
    const finish = ctx=>{
      if (!ready) { dispatch(); ctx.after(32,finish); return }
      this.busy = ''
      try {
        if (failure) this.message = failure
        else done(value,ctx)
      } catch(e) { this.message = String(e) }
      ctx.notify()
    }
    cx.task(finish)
    cx.notify()
  }

  connect(cx) {
    const path = this.python.value.trim()
    if (!path || path.startsWith('-')) throw Error('Enter a Python executable')
    const kernel = new Kernel(cx.now)
    this.job(cx,'Starting Python…',task=>kernel.start(path,task,path==='auto' || path===this.detected),(data,ctx)=>{
      this.python.release(ctx)
      this.python = input(data.executable)
      this.kernel = kernel
      this.files = data.files
      this.version = data.python
      this.setup = false
      this.log = []
      this.selected.clear()
      this.epoch = 0
      for (const book of this.books) for (const cell of book.cells) cell.run = null
      localStorage.setItem('python',path==='auto'||path===this.detected?'auto':path)
      this.message = 'Python ready'
    })
  }

  request(cx,req,done) {
    if (!this.kernel) { this.setup = true; this.message = 'Start Python, then repeat the action.'; return }
    this.job(cx,req.op==='run'?'Confirm execution in the Python terminal':'Working…',
      task=>this.kernel.send(req,task),done)
  }

  cell(data={}) {
    return {id:++this.serial,source:'',...data}
  }

  activate(book,cx,index=0) {
    const previous = this.book?.cells.find(x=>x.id===this.editId)
    if (previous?.md) {
      previous.preview?.release(cx)
      previous.preview = markdown(previous.source)
      previous.previewText = previous.source
    }
    this.edit?.release(cx)
    this.edit = null
    this.book = book
    this.index = index
    if (book !== this.lastBook) this.body.scroll_to(0,0)
    this.lastBook = book
    this.saving = false
    this.history = false
    if (!book) return
    const cell = book.cells[index]
    this.editId = cell.id
    this.edit = editor(cell.source,{language:cell.md?'Markdown':'Python',wrap:true,onChange:(s,ctx)=>{
      cell.source = s
      book.dirty = true
      ctx.notify()
    }})
  }

  create(cx,name,cells,dirty=true) {
    const book = {name,cells:(cells.length?cells:[{}]).map(x=>this.cell(x)),dirty}
    this.books.push(book)
    this.activate(book,cx)
  }

  save(cx,script=false) {
    this.name.release(cx)
    this.name = input(this.book.name.slice(0,-6)+(script?".py":".ipynb"))
    this.saving = true
  }

  run(cx,all) {
    const book = this.book
    const targets = (all?book.cells:[book.cells[this.index]]).filter(c=>!c.md && c.source.trim())
    if (!targets.length) { this.message='Select a nonempty Python cell'; return }
    const cells = targets.map(({id,source})=>({id,source}))
    this.request(cx,{op:'run',cells,reset:all},({runs})=>{
      if (all) {
        this.selected.clear()
        this.epoch = (this.epoch||0)+1
      }
      for (const r of runs) {
        const run = {...r,number:this.log.length+1,epoch:this.epoch||0}
        this.log.push(run)
        const cell = targets.find(c=>c.id===r.id)
        Object.assign(cell,{run,number:run.number,output:r.output,error:r.error})
      }
      book.dirty = true
      this.message = runs.some(r=>r.error)?'Stopped on error':'Execution complete'
    })
  }

  slice(selected=this.selected) {
    const epochs = new Set(this.log.map(r=>r.epoch))
    const result = []
    for (const epoch of epochs) result.push(...gather(this.log.filter(r=>r.epoch===epoch),selected))
    return result
  }

  render() {
    const c = {background:'#181b21',foreground:'#edf0f5',chrome:'#222630',surface:'#20242c',raised:'#303744',input:'#161920',hover:'#354254',selected:'#334665',accent:'#357ace',accent_foreground:'#ffffff',border:'#39404d',muted:'#a6b1c4',done:'#52c196',blocked:'#fa7878',ansi3:'#ef993d',ansi5:'#b39aff',...theme()}
    let seq = 0
    const action = (text,fn,active=false) => div().id('action-'+(++seq)).px(9).py(5).rounded(3)
      .bg(active?c.accent:c.chrome).hover_bg(active?c.selected:c.hover).cursor_pointer()
      .text_color(active?c.accent_foreground:c.foreground).child(text).on_click((_,cx)=>{
        if (this.busy) return
        this.message=''
        try { fn(cx) } catch(e) { this.message=String(e) }
        cx.notify()
      })
    const root = col().w('100%').h('100%').bg(c.background).text_color(c.foreground).text_size(12)
    const top = row().flex_none().bg(c.chrome).h(34).px(10).gap(4)
      .child(label('◉',c.ansi3,20)).child(label('JupyterLab',c.foreground,14).font_weight(600).pr(14))
    root.child(top)
    const status = row().flex_none().bg(c.chrome).h(26).px(12).gap(12)
      .child(label(this.kernel?'●  Python '+this.version:'○  Python offline',this.kernel?c.done:c.muted))
      .child(label(short(this.busy||this.message||''),c.foreground).flex_1())
    if (this.setup) {
      const form = col().w('90%').max_w(510).gap(14).p(26).bg(c.surface).border(1).border_color(c.border).rounded(8)
        .child(label('◉    JUPYTERLAB    /    JEG',c.accent,13).font_weight(600))
        .child(label('Choose your Python environment',c.foreground,22).font_weight(600))
        .child(div().text_color(c.muted).child(this.detected?'Found '+this.detected+' in this project. Confirm or edit the interpreter path.':'Auto searches .venv and venv, including nested environments. Or enter a Python executable path.'))
        .child(div().h(36).child(this.python.render()))
        .child(div().text_color(c.muted).child('Use a trusted Python 3.9+ interpreter. It runs locally in a Jeg terminal. Review code there before execution.'))
        .child(row().gap(8).child(action('Start Python',cx=>this.connect(cx),true)).child(action('Continue offline',()=>{this.setup=false})))
      return root.child(col().flex_1().justify_center().items_center().child(form)).child(status)
    }
    const book = this.book
    const toggle = name=>{this.panel=this.panel===name?'':name}
    top.child(action('Launcher',cx=>this.activate(null,cx))).child(action('View',()=>toggle('Files')))
      .child(action('Kernel',()=>{this.setup=true})).child(action('History',()=>{this.history=!this.history}))
      .child(gap()).child(label(this.python.value,c.muted))
    const main = row().flex_1().min_h(0)
    root.child(main).child(status)
    const rail = col().h('100%').flex_none().bg(c.chrome).gap(8).pt(8)
    for (const [name,icon] of [['Files','▤'],['Outline','☷'],['Variables','ƒx']])
      rail.child(action(icon,()=>toggle(name),this.panel===name).tooltip(name))
    main.child(rail)
    const side = col().w(206).h('100%').flex_none().bg(c.surface).border_r(1).border_color(c.border).track_scroll(this.nav)
    if (this.panel) main.child(side)
    side.child(row().p(8).gap(6).child(label(this.panel,c.foreground,13).font_weight(600)).child(gap())
      .child(action('+',cx=>this.activate(null,cx),true)))
    if (this.panel==='Files') {
      for (const b of this.books.slice(-40)) side.child(action((b.dirty?'•  ':'▣  ')+b.name,cx=>this.activate(b,cx),book===b).truncate())
      side.child(row().px(8).child(label('/   Project notebooks',c.muted)).child(gap())
        .child(action('↻',cx=>this.request(cx,{op:'list'},d=>{this.files=d.files}))))
      for (const name of this.files) side.child(action('▣   '+name,cx=>{
        const open = this.books.find(b=>b.name===name && !b.dirty)
        if (open) this.activate(open,cx)
        else this.request(cx,{op:'open',name},(d,ctx)=>this.create(ctx,name,parse(d.book),false))
      },book?.name===name).truncate())
      if (!this.kernel) side.child(action('Connect Python',cx=>this.connect(cx)))
    }
    if (this.panel==='Outline' && book) book.cells.slice(0,100).forEach((cell,i)=>{
      side.child(action((i+1)+'   '+(cell.source.split('\n')[0].slice(0,24)||'Empty cell'),cx=>{
        this.activate(book,cx,i)
        this.body.scroll_to_item(i%24)
      },i===this.index).truncate())
    })
    const toggleKey = key=>this.selected.has(key)?this.selected.delete(key):this.selected.add(key)
    if (this.panel==='Variables') {
      const seen = new Set()
      for (const r of this.log.slice().reverse()) {
        if (r.epoch!==(this.epoch||0) || seen.size>=80) break
        for (let j=r.units.length-1;j>=0;j--) for (const name of r.units[j].writes) {
          if (seen.has(name)) continue
          seen.add(name)
          const key = r.number+'.'+j
          side.child(action(name+'    ['+r.number+']',()=>toggleKey(key),this.selected.has(key)))
        }
      }
      if (!seen.size) side.child(label('Run a cell to see definitions',c.muted).p(8))
    }
    const center = col().flex_1().h('100%')
    main.child(center)
    const tabs = row().flex_none().bg(c.raised).gap(2).h(32)
    center.child(tabs)
    for (const b of this.books.slice(-6)) tabs.child(action('▣  '+b.name+(b.dirty?'  •':''),cx=>this.activate(b,cx),book===b).max_w(185).truncate())
    tabs.child(action('+  Launcher',cx=>this.activate(null,cx),!book))
    const page = col().flex_1().track_scroll(this.body).p(16).gap(10)
    const slice = this.slice()
    const gatherBook = (cx,items)=>this.create(cx,'Gathered-'+(this.books.length+1)+'.ipynb',items.map(({source,output})=>({source,output})))
    if (this.selected.size) center.child(row().gap(6).p(6).bg(c.selected)
      .child(label(slice.length+' cells in execution order',c.foreground))
      .child(action('Gather to notebook',cx=>gatherBook(cx,slice),true))
      .child(action('Preview',()=>{this.history='preview'}))
      .child(action('Clear',()=>{this.selected.clear();this.history=false})))
    if (this.history) {
      center.child(page)
      const preview = this.history==='preview'
      page.child(row().gap(10).child(label(preview?'Gathered Python':'Execution history',c.foreground,18)).child(action('Back',()=>{this.history=false})))
      const runs = preview?slice:this.log.slice().reverse()
      if (!runs.length) page.child(label('Run a Python cell to record its first revision.',c.muted))
      for (const r of runs.slice(0,40)) {
        const current = this.log.filter(x=>x.id===r.id).pop()
        const box = col().flex_none().bg(c.surface).p(10).gap(5)
        const head = row().gap(8).child(label('In ['+r.number+']',c.accent))
        if (!r.error && !preview) head.child(action('Recover slice',cx=>gatherBook(cx,this.slice(new Set([String(r.number)])))))
        if (!preview && current!==r && current.source!==r.source) {
          box.child(label('Latest ['+current.number+']',c.muted)).child(div().font_mono().text_color(c.muted).child(short(current.source)))
        }
        box.child(head).child(div().font_mono().child(short(r.source)))
        if (r.output) box.child(div().text_color(r.error?c.blocked:c.accent).child(short(r.output)))
        page.child(box)
      }
      return root
    }
    if (!book) {
      center.child(page)
      const launch = col().w('90%').max_w(900).gap(16).pt(26)
      page.items_center().child(launch)
      const section = (title,mark,color)=>launch.child(row().gap(12).border_b(1).border_color(c.border).pb(10)
        .child(label(mark,color,24)).child(label(title,c.foreground,17)))
      const tile = (title,mark,color,fn)=>col().id('launch-'+title).w(136).h(112).gap(12)
        .items_center().justify_center().bg(c.surface).border(1).border_color(c.border)
        .rounded(5).hover_bg(c.hover).cursor_pointer()
        .child(label(mark,color,30).font_weight(600)).child(label(title,c.foreground,13))
        .on_click((_,cx)=>{ if (!this.busy) { fn(cx); cx.notify() } })
      section('Notebook','▣',c.ansi3)
      launch.child(row().gap(14)
        .child(tile('Python 3','Py',c.accent,cx=>this.create(cx,'Untitled-'+(this.books.length+1)+'.ipynb',[])))
        .child(tile('Analysis','▥',c.done,cx=>this.create(cx,'Analysis.ipynb',[
          {md:true,source:'# Distribution summary'},
          {source:'from statistics import mean, median\nvalues = [12, 18, 19, 21, 30]'},
          {source:'summary = dict(mean=mean(values), median=median(values))\nsummary'}
        ]))))
      section('Console','›_',c.accent)
      launch.child(row().gap(14)
        .child(tile('Python console','>>>',c.accent,cx=>this.job(cx,'Opening console',()=>terminal([this.python.value,'-i'],'Python console'))))
        .child(tile('Terminal','$_',c.foreground,cx=>this.job(cx,'Opening terminal',()=>terminal(undefined,'Terminal')))))
      section('Workspace','☷',c.muted)
      launch.child(row().gap(14).child(tile('Environment','⚙',c.muted,()=>{this.setup=true}))
        .child(tile('Revisions','↶',c.ansi5,()=>{this.history=true})))
      return root
    }
    const cells = book.cells, i=this.index, active=cells[i]
    status.child(label('Cell '+(i+1)+' / '+cells.length+'    '+book.name,c.muted))
    const insert = (cx,md)=>{
      cells.splice(i+1,0,this.cell({md}))
      book.dirty=true
      this.activate(book,cx,i+1)
      this.body.scroll_to_item((i+1)%24)
    }
    const move = (cx,k)=>{
      if (k<0 || k>=cells.length) return
      cells.splice(i,1)
      cells.splice(k,0,active)
      book.dirty=true
      this.activate(book,cx,k)
      this.body.scroll_to_item(k%24)
    }
    center.child(row().flex_none().bg(c.chrome).p(4).gap(3)
      .child(action('Save as',cx=>this.save(cx))).child(action('.py',cx=>this.save(cx,true)))
      .child(action('+ Code',cx=>insert(cx,false))).child(action('+ Markdown',cx=>insert(cx,true)))
      .child(action('▶ Run',cx=>this.run(cx,false),true)).child(action('↻ Run all',cx=>this.run(cx,true)))
      .child(gap()).child(label('Python 3   '+(this.busy?'●':'○'),c.muted).pr(8)))
    if (this.saving) {
      const dialog = col().gap(14).w(360).p(22).bg(c.surface).border(1).border_color(c.border)
        .child(label('Save File As…',c.foreground,18)).child(div().h(32).child(this.name.render()))
        .child(label(this.message||'Creates a new file in the project root.',c.muted))
        .child(row().gap(8).child(gap()).child(action('Cancel',()=>{this.saving=false}))
          .child(action('Save',cx=>{
            const name = this.name.value.trim(), script=name.endsWith('.py')
            const text = serialize(cells.map(x=>x.run && x.run.source!==x.source?{...x,output:'',number:null}:x),script)
            this.request(cx,{op:'save',name,text},d=>{
              this.files=d.files
              if (!script) { book.name=name;book.dirty=false }
              this.saving=false
              this.message='Saved '+name
            })
          },true)))
      return root.child(div().absolute().top(0).bottom(0).left(0).right(0).bg('#00000055').child(col().w('100%').h('100%').justify_center().items_center().child(dialog)))
    }
    center.child(page)
    const first = Math.floor(i/24)*24
    cells.slice(first,first+24).forEach((cell,n)=>{
      const index=first+n, on=index===i, key=String(cell.number)
      const included=cell.run && slice.some(r=>r.number===cell.number)
      const box=col().flex_none().border_l(4).border_color(on?c.accent:included?c.ansi5:c.background).pl(10).gap(5)
      const head=row().gap(5).child(action(cell.md?'Markdown':'In ['+(cell.number??' ')+']',cx=>this.activate(book,cx,index),on))
      if (on) {
        head.child(label(cell.md?'Markdown':'Python',c.muted)).child(gap())
          .child(action('↑',cx=>move(cx,i-1))).child(action('↓',cx=>move(cx,i+1)))
          .child(action('Delete',cx=>{
            active.preview?.release(cx)
            cells.splice(i,1)
            if (!cells.length) cells.push(this.cell())
            book.dirty=true
            this.activate(book,cx,Math.min(i,cells.length-1))
          }))
      }
      box.child(head)
      if (on) box.child(div().h(Math.min(360,Math.max(58,cell.source.split('\n').length*21+22))).child(this.edit.render()))
      else if (cell.md && cell.preview && cell.previewText===cell.source) box.child(div().h(88).child(cell.preview.render()))
      else box.child(div().id('cell-'+cell.id).p(10).bg(included?c.selected:c.input).font_mono().cursor_pointer()
        .child(short(cell.source)||'Click to edit').on_click((_,cx)=>{if(!this.busy){this.activate(book,cx,index);cx.notify()}}))
      if (cell.run && cell.run.source!==cell.source) box.child(label('Edited since execution',c.ansi3))
      if (included) box.child(div().font_mono().text_color(c.ansi5).child('Gathered  ·  '+short(slice.find(r=>r.number===cell.number).source)))
      if (cell.run && !cell.error) box.child(action(short(cell.output||'Select execution ['+key+']'),()=>toggleKey(key),this.selected.has(key))
        .font_mono().border_l(2).border_color(c.accent))
      else if (cell.output) box.child(div().font_mono().text_color(cell.error?c.blocked:c.muted).child(short(cell.output)))
      page.child(box)
    })
    if (first) page.child(action('Previous cells',cx=>this.activate(book,cx,first-1)))
    if (first+24<cells.length) page.child(action('Next cells',cx=>this.activate(book,cx,first+24)))
    return root
  }
}
