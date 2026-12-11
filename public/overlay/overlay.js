const el=id=>document.getElementById(id)
const assets=await (await fetch('calibration.json')).json()
const photo=async name=>{
  const picture=new Image();picture.src=name+'.png';await picture.decode();return picture
}
const [oldPic,newPic]=await Promise.all([photo('old'),photo('new')])
const view=el('merged'),ctx=view.getContext('2d')
let x=0,opacity=.5,pixels=0,paintCount=0

function paint() {
  const left=document.createElement('canvas'),right=document.createElement('canvas')
  left.width=right.width=oldPic.width
  left.height=right.height=oldPic.height
  const a=left.getContext('2d'),b=right.getContext('2d')
  a.drawImage(oldPic,0,0);b.drawImage(newPic,0,0)
  pixels=Math.max(pixels,left.width*left.height+right.width*right.height+view.width*view.height)
  ctx.globalAlpha=1;ctx.drawImage(left,x,0,640,360,0,0,640,360)
  ctx.globalAlpha=opacity;ctx.drawImage(right,x,0,640,360,0,0,640,360)
  ctx.globalAlpha=1
  paintCount++
}

el('position').oninput=()=>{x=Number(el('position').value);paint()}
el('ratio').oninput=()=>{opacity=Number(el('ratio').value)/100;paint()}
el('save').onclick=()=>{
  const p=x+320
  el('evidence').textContent=JSON.stringify({old:[p,180],new:[p,180]})
}
window.overlayState=()=>({pixels,paintCount})
paint()
