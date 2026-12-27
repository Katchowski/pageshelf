// Small landscape bookplates. No uploaded markup runs on the library screen.
const inks = ['#ebbcba','#9ccfd8','#c4a7e7','#f6c177','#eb6f92','#a8c8bd'];
const skies = [
  ['#42385d','#c78193','#f6c9a5','#ab657e','#704762','#422e50','#261f3a'],
  ['#242847','#457f95','#9ccfd8','#447888','#30566e','#243951','#1b2339'],
  ['#302950','#8062a3','#e2bafa','#735695','#58407a','#382d59','#201c36'],
  ['#72445d','#dc8f85','#fed9a2','#cf776b','#99526b','#582f52','#2c203a'],
  ['#38305c','#8d5880','#f699a2','#934f75','#603a61','#3c2c50','#271d38'],
  ['#20233f','#45747c','#bfe4d5','#487b83','#325962','#263e4d','#1c2435']
];
function hashText(s) {
  let n=5381;
  for(const c of s) n = (Math.imul(n,33) ^ c.codePointAt(0)) >>> 0;
  return n;
}
function landscape(seed, variant) {
  let state=seed;
  const pick = n => {state=(Math.imul(1664525,state)+1013904223)>>>0; return Math.floor(n*state/4294967296);};
  const [sky,glow,light,far,mid,near,ink]=skies[variant%skies.length];
  const sun = 78+pick(260), y=51+pick(31), radius=22+pick(19);
  const path=(d,fill,o=1)=>`<path d="${d}" fill="${fill}" opacity="${o}"/>`;
  const circle=(x,y,r,c,o=1)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${c}" opacity="${o}"/>`;
  const repeat=(n,draw)=>Array.from({length:n},(_,i)=>draw(i)).join('');
  const line=(x,y,w,c,o=1,h=1)=>path(`M${x} ${y}h${w}v${h}h-${w}Z`,c,o);
  const hill=(d,c)=>path(`M-2 154V${d}V154Z`,c);
  const pine=(x,y,h,c)=>`<g transform="translate(${x} ${y}) scale(${h/100})">`+
    path('M0 -100l-11 34 5 -3 -13 27 10 -5 -17 31 10 -4 -13 15 26 -2V1h6v-8l25 2 -12 -16 9 4 -18 -32 11 7 -13 -29 6 5Z',c)+'</g>';
  const forest=(n,base,height,c)=>repeat(n,i=>pine(Math.round(420*i/(n-1)),base+pick(8),10+pick(height),c));
  const hills=()=>hill('86L30 78 60 85 122 55 160 75 193 64 250 95 330 62 352 68 380 55 422 72',far)+
    hill('115Q49 96 85 99T170 93T267 107T339 89T422 83',mid);
  let image=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 152" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset=".55" stop-color="${glow}"/><stop offset=".86" stop-color="${light}"/></linearGradient></defs>
    <path fill="url(#s)" d="M0 0h420v152H0z"/>`;
  image+=repeat(50,()=>circle(pick(420),pick(82),0.3+pick(9)/10,'#fff1df',0.25+pick(70)/100));
  image+=circle(sun,y,radius+14,light,.06)+circle(sun,y,radius+6,light,.11)+circle(sun,y,radius,light);
  image+=repeat(14,()=>line(pick(420)-20,32+pick(64),12+pick(75),light,.28,1+pick(2)));
  if (variant===0 || variant===5) {
    image+=hills()+hill('91Q55 96 121 118T261 123T422 96',near);
    image+=forest(84,143,24,near)+hill('114Q75 130 150 137T278 138T422 113',ink);
    image+=repeat(24,i=>pine(i%2?pick(95):420-pick(94),144,15+pick(67),ink));
  } else if (variant===1) {
    image+=hills()+line(0,108,420,mid,1,48);
    image+=repeat(48,()=>line(pick(420),108+pick(43),4+pick(54),near,.5));
    image+=repeat(22,()=>line(sun+pick(60)-40,109+pick(37),7+pick(25),light,.6));
    image+=hill('124L56 107 100 112 145 135 190 152 422 152',near);
    image+=path('M68 111l5-53h14l6 56Z M71 58v-3h18v3Z M70 45l10-8 10 8Z M74 45h12v10H74Z',ink);
    image+=line(77,46,6,light,1,8)+line(72,68,16,far,1,6);
    image+=hill('130L48 117 121 142 220 152 279 152 364 132 400 138 422 123',ink);
  } else if (variant===2) {
    for (const [j,c] of [far,mid,near,ink].entries()) {
      let x=-3;
      while(x<420) {
        const w=12+pick(32), top=47+j*22+pick(35);
        image+=line(x,top,w,c,1,154-top);
        if(pick(3)===0) image+=line(x+6,top-18,2,c,1,19)+circle(x+7,top-18,1.3,light);
        for(let a=x+4;a<x+w-4;a+=6) for(let b=top+6;b<150;b+=8) if(!pick(4)) image+=line(a,b,3,light,.68,3);
        x+=w-1;
      }
    }
  } else if (variant===3) {
    image+=hill('95Q80 51 154 83T286 91T422 72',far)+hill('119Q64 126 172 88T360 117L422 143',mid);
    image+=hill('86Q66 83 143 123T300 117T422 96',near)+hill('150Q95 114 190 136T422 123',ink);
    image+=`<g fill="none" stroke="${ink}" stroke-width="8" stroke-linecap="round"><path d="M85 142V70M85 110q-18 0-18-14V87M85 100q16 0 16-12V77M327 147V100M327 125q-12 0-12-9v-6"/></g>`;
  } else {
    image+=hill('90L68 60 132 82 174 58 228 89 325 41 422 94',far);
    image+=hill('112L48 93 119 32 198 100 274 67 320 98 396 65 422 82',mid);
    image+=path('M80 66l39-34 45 39-34-17 3 11-17-11-17 16 4-12Z M246 80l28-13 25 16-22-6-8 5 1-6Z',light,.85);
    image+=hill('84L49 96 116 119 202 131 270 117 354 93 422 100',near)+forest(90,154,29,ink)+line(0,144,420,ink,1,10);
  }
  const birds=sun>210?135:277;
  image+=repeat(4,()=>path(`M${birds+pick(51)} ${20+pick(30)}q5-1 8 2q4-4 10-3q-7 2-10 6q-3-3-8-5Z`,ink,.9));
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(image+'</svg>');
}
