// Sky at zenith, upper sky, haze, horizon, mountain shadow and foreground.
// Keep a warm horizon even in the cool palettes so the sun remains luminous.
const colors={
  violet: ['#211842','#463477','#895099','#e38096','#433064','#110f27'],
  blue:   ['#0c204b','#204880','#577ebe','#eea197','#233f73','#07152d'],
  sky:    ['#092e49','#166080','#49a6ae','#ffc39c','#25576e','#061c2a'],
  green:  ['#072b32','#175452','#519578','#efbd79','#224f4a','#061d20'],
  yellow: ['#332238','#784341','#c78141','#ffc364','#6c4130','#21151b'],
  orange: ['#391929','#813337','#df5f33','#ffaa51','#7b3632','#240f18'],
  red:    ['#300f29','#76243d','#bb3545','#ff8657','#71243b','#200d1b'],
  rose:   ['#351a40','#783565','#cb6099','#ffa88f','#773958','#220f29'],
  brown:  ['#2e202e','#664441','#ad7256','#f5ae71','#684338','#1d141b'],
  neutral:['#1b202e','#424b5c','#828695','#dbb8a5','#414959','#10131b']
};

function blend(a,b,t){
  const rgb=[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t));
  return '#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
}

export function landscapePalette(theme='violet-dark'){
  const [accent,mode]=theme.split('-');
  const [night,upper,haze,horizon,shadow,ink]=colors[accent]||colors.violet;
  const light=mode==='light';
  const air=light?blend(haze,'#ffefe3',.31):haze;
  const glow=light?blend(horizon,'#ffeaca',.38):horizon;
  return {
    sky:[light?blend(upper,air,.38):night,light?blend(upper,air,.67):upper,air,glow,'#ffbf74'],
    mountains:[blend(air,glow,.32),blend(air,shadow,.48),light?blend(shadow,air,.32):shadow,
      blend(shadow,ink,light ? .32 : .56),blend(shadow,ink,.8),ink],
    water:[glow,blend(air,shadow,.21),shadow,ink],
    ink,shade:blend(night,ink,.5),mist:blend(air,'#ffffff',.79)
  };
}

// A timber lookout in three-quarter view. Coordinates are relative to its deck.
function lookout(c,x,y,scale,ink,shade){
  c.save();
  c.translate(x,y);
  c.scale(scale,scale);
  function beam(x1,y1,x2,y2,width=1,color=ink){
    c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);c.stroke();
  }
  function panel(color,...points){
    c.fillStyle=color;c.beginPath();
    for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
    c.closePath();c.fill();
  }
  // Splayed legs, diagonal bracing and switchback stairs.
  for(const a of [-20,20])beam(a,0,a*1.48,118,4);
  beam(8,0,13,116,3);
  beam(-11,0,-15,116,2,shade);
  for(let i=0;i<3;i++){
    const top=i*34,bottom=top+34,left=-20-i*2.7,right=8+i*1.5,edge=20+i*2.7;
    beam(left,top,right+1.5,bottom,2);
    beam(right,top,left-2.7,bottom,2);
    beam(right,top,edge+2.7,bottom,1.6);
    beam(edge,top,right+1.5,bottom,1.6);
    beam(left-4,bottom,edge+4,bottom,2.7);
    const start=i%2?-21:6,end=i%2?6:-21;
    beam(start,top,end,bottom,3);
    beam(start,top-6,end,bottom-6,1);
    for(let j=0;j<12;j++){
      const a=start+(end-start)*j/12,b=top+34*j/12;
      beam(a-2,b,a+2,b,1.3);
      if(j%3===0)beam(a,b,a,b-6);
    }
  }
  beam(-29,0,29,0,5);
  beam(-28,0,-21,12,2);beam(28,0,21,12,2);
  // Projecting eaves, shaded side wall and a band of lit windows.
  panel(ink,-20,-25,19,-25,19,0,-20,0);
  panel(shade,-20,-22,7,-22,7,-2,-20,-2);
  c.shadowBlur=9;c.shadowColor='#ff963c';
  for(let j=0;j<6;j++){
    c.fillStyle=['#fff2b5','#ffd881','#ffbe58','#ffcf69','#f39846','#c5653f'][j];
    c.fillRect(-18.5+6*j,-21,4.7,10);
  }
  c.shadowBlur=0;
  beam(-20,-18,18,-18,.8);
  panel(ink,-26,-23,-10,-33,10,-33,25,-23);
  panel(shade,-26,-24,-10,-33,0,-33,10,-24);
  beam(-26,-23,25,-23,2.4);beam(-25,-24,-10,-33,1,'#ffbb7a');
  beam(-28,-8,28,-8,1.5);beam(-28,-4,28,-4,.8);
  for(let a=-28;a<=28;a+=7)beam(a,0,a,-9,1.2);
  beam(12,-29,12,-54,1.5);beam(6,-47,18,-47);beam(8,-43,16,-43);
  beam(-14,-29,-14,-39,3);beam(-17,-39,-11,-39,2);
  c.shadowColor='#ff5734';c.shadowBlur=7;c.fillStyle='#ff8052';
  c.beginPath();c.arc(12,-55,1.6,0,Math.PI*2);c.fill();
  c.restore();
}

// Watch the applied theme, including remote Wi-Fi updates that bypass the picker.
let observer,cached;
function observeTheme(){
  if(observer)return;
  observer=new MutationObserver(()=>{
    const canvas=document.querySelector('.desktop-home .mix-hero canvas');
    if(canvas && canvas.dataset.palette!==document.documentElement.dataset.theme)dusk(canvas);
  });
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
}

export function dusk(canvas) {
  observeTheme();
  const theme=document.documentElement.dataset.theme||'violet-dark';
  const palette=landscapePalette(theme);
  const sameTheme=canvas.dataset.palette===theme;
  canvas.dataset.palette=theme;
  for(const key of ['ink','shade','mist'])canvas.parentElement.style.setProperty('--scene-'+key,palette[key]);
  const ratio=Math.max(2,Math.min(7,canvas.clientWidth/(canvas.clientHeight||1)));
  const w=Math.round(320*ratio),h=320;
  if(sameTheme&&canvas.width===Math.round(w*1.5)&&canvas.height===h*1.5)return;
  if(cached?.dataset.palette===theme && cached.width===Math.round(w*1.5)){
    canvas.width=cached.width;canvas.height=cached.height;
    canvas.getContext('2d').drawImage(cached,0,0);return;
  }
  canvas.width=Math.round(w*1.5);canvas.height=h*1.5;
  const c=canvas.getContext('2d');
  c.scale(1.5,1.5);
  let seed=3814;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const x=w*.735,water=222;
  function paint(gradient,colors,top=0){
    colors.forEach((v,i)=>gradient.addColorStop(i/(colors.length-1),v));
    c.fillStyle=gradient;c.fillRect(0,top,w,h-top);
  }
  paint(c.createLinearGradient(0,0,0,water),palette.sky);
  paint(c.createRadialGradient(x,166,8,x,166,285),['#ffde8c','#ff926e94','#ff65801a','#ff757500']);
  for(let i=0;i<330;i++){
    const a=rand()*w,b=rand()*145,r=rand()**3*1.2+.22;
    c.fillStyle='rgba(255,244,215,'+rand()*(1-b/160)+')';
    c.beginPath();c.arc(a,b,r,0,7);c.fill();
  }
  // Wisps of backlit cloud.
  for(let i=0;i<28;i++){
    const a=rand()*w,b=55+rand()*117;
    for(let j=0;j<20;j++){
      c.fillStyle='rgba(255,184,171,.042)';
      c.beginPath();c.ellipse(a+rand()*85,b+rand()*7,rand()*65,.4+rand()*1.1,-.04,0,7);c.fill();
    }
  }
  const sun=c.createLinearGradient(0,87,0,184);
  sun.addColorStop(0,'#fffada');sun.addColorStop(1,'#ffb573');
  c.fillStyle=sun;c.shadowColor='#ffbf73';c.shadowBlur=30;
  c.beginPath();c.arc(x,139,49,0,7);c.fill();c.shadowBlur=0;
  function pine(a,b,size){
    c.fillRect(a-size*.017,b-size,size*.034,size);
    for(let i=1;i<9;i++){
      const y=b-size+i*size*.10,r=size*(i+1)*.019;
      c.beginPath();c.moveTo(a,y-size*.19);c.lineTo(a-r,y+rand()*size*.04);
      c.lineTo(a,y-size*.04);c.lineTo(a+r,y);c.fill();
    }
  }
  function ridge(points,color,trees=0){
    const line=[];
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i];
      for(let j=Math.floor(a[0]*w);j<b[0]*w;j++){
        const f=(j-a[0]*w)/((b[0]-a[0])*w);
        line[j]=a[1]+(b[1]-a[1])*f+Math.sin(j*.06+i)*2+Math.cos(j*.17)+rand()*2;
      }
    }
    c.fillStyle=color;c.beginPath();c.moveTo(0,h);
    line.forEach((v,j)=>c.lineTo(j,v));c.lineTo(w,h);c.fill();
    if(trees)for(let j=0;j<w;j+=1+rand()*trees*.09)pine(j,line[Math.floor(j)]+3,trees*(.25+rand()*.85));
  }
  ridge([[0,94],[.29,86],[.53,154],[.61,128],[.69,165],[.735,175],[.81,139],[.84,150],[.96,100],[1,122]],palette.mountains[0]);
  ridge([[0,110],[.45,99],[.56,161],[.62,151],[.74,195],[.83,162],[.9,147],[1,106]],palette.mountains[1]);
  ridge([[0,140],[.39,115],[.55,171],[.66,192],[.72,210],[.84,174],[.89,178],[1,125]],palette.mountains[2],7);
  ridge([[0,86],[.43,153],[.53,196],[.67,212],[.74,225],[.88,194],[1,166]],palette.mountains[3],12);
  paint(c.createLinearGradient(0,water,0,h),palette.water,water);
  for(let i=0;i<1250;i++){
    const b=rand()**2*92,a=x+(rand()-.5)*(105+b*3);
    c.fillStyle=Math.abs(a-x)<23+rand()*b?'#ffcd8666':palette.ink+'3a';
    c.fillRect(a,water+b,rand()*30,.3+rand());
  }
  // Site the tower above the eastern shore, with its feet behind the tree line.
  lookout(c,w*.868,222-93*Math.min(1.05,w/840),Math.min(1.05,w/840),palette.ink,palette.shade);
  ridge([[0,147],[.38,154],[.51,210],[.64,237],[.75,282],[.9,229],[1,184]],palette.mountains[4],17);
  ridge([[0,107],[.4,164],[.52,230],[.66,281],[.76,307],[.87,259],[1,213]],palette.mountains[5],36);
  for(let i=0;i<24;i++)pine(w*(.91+.1*rand()),285,60+rand()*110);
  cached=document.createElement('canvas');
  cached.dataset.palette=theme;
  cached.width=canvas.width;cached.height=canvas.height;
  cached.getContext('2d').drawImage(canvas,0,0);
}
