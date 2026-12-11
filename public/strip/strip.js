const get = id => document.getElementById(id)
const strip = get('strip')
const data = await (await fetch('stills.json')).json()
let camera = 'front', selection = 0, sequence = 0, start = 0
const loads = {full:0, thumbnails:0}

const picture = (key,frame) => {
  const image = new Image()
  image.src = `${key}-${frame}.png`
  return image.decode().then(()=>image)
}

function paint(image,canvas,width) {
  canvas.width = width
  canvas.height = Math.floor(width * 9 / 16)
  canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height)
}

function stripDraw() {
  strip.replaceChildren()
  for (let i=0;i<48;i++) {
    const row=document.createElement('button')
    row.id='f'+i; row.className='shot'; row.textContent=String(i)
    if (i===selection) row.classList.add('chosen')
    strip.append(row)
    row.onclick=()=>show(i)
    if (!data[camera].includes(i)) {row.textContent+=' · 缺帧';continue}
    const canvas=document.createElement('canvas')
    row.append(canvas)
    void picture(camera,i).then(image=>{loads.thumbnails++;paint(image,canvas,320)})
  }
}

async function show(frame) {
  selection=frame
  strip.querySelector('.chosen')?.classList.remove('chosen')
  get('f'+frame)?.classList.add('chosen')
  const key=camera
  const own=++sequence
  const canvas=get('full')
  const available=data[key].filter(i=>i<=frame)
  const id=available.at(-1)
  const image=await picture(key,id)
  loads.full++
  paint(image,canvas,320)
  get('key').textContent=key+' '+frame
}

function change(next) {
  camera=next
  stripDraw()
  void show(selection)
}

get('front').onclick=()=>change('front')
get('side').onclick=()=>change('side')
get('first').onclick=()=>{start=0;strip.scrollTop=0;void show(0)}
get('end').onclick=()=>{start=36;strip.scrollTop=strip.scrollHeight;void show(47)}
get('save').onclick=()=>{get('record').textContent=get('key').textContent;localStorage.setItem('strip-evidence',get('record').textContent)}
get('record').textContent=localStorage.getItem('strip-evidence')||''
strip.onkeydown=event=>{
  if (!['ArrowRight','ArrowLeft'].includes(event.key)) return
  event.preventDefault()
  const next=Math.min(47,Math.max(0,selection+(event.key==='ArrowRight'?1:-1)))
  start=Math.floor(next/12)*12
  void show(next)
  get('f'+next).scrollIntoView({block:'nearest'})
}
window.stripLoads=()=>({...loads})
stripDraw();void show(selection)
