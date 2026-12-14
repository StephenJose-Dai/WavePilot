'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 const chapters=[...document.querySelectorAll('.reader article')];
 const links=[...document.querySelectorAll('#contents a')];
 const query=$('query');
 function show(){
  const n=Math.max(0,chapters.findIndex(a=>'#'+a.id===location.hash));
  chapters.forEach((a,i)=>{a.hidden=n!==i;links[i].removeAttribute('aria-current');});
  links[n].setAttribute('aria-current','page');
  $('step').textContent=String(n+1).padStart(2,'0')+' / '+chapters.length;
  $('section').textContent='Manual  /  '+links[n].parentElement.querySelector('b').textContent;
  document.title=links[n].textContent+' · WavePilot manual';
  for(const [id,offset] of [['prev',-1],['next',1]]){
   const t=$(id),link=links[n+offset];
   t.hidden=!link;
   if(link){t.href=link.hash;t.textContent=offset===1?link.textContent+' →':'← '+link.textContent;}
  }
  query.value='';filter();
  if(innerWidth<=760){
   $('contents').classList.remove('open');
   $('toggle').setAttribute('aria-expanded','false');
   $('toggle').textContent='Contents ＋';
  }
  window.scrollTo(0,0);
 }
 function filter(){
  const terms=query.value.trim().toLowerCase().split(/\s+/);
  let count=0;
  links.forEach((a,i)=>{
    const words=(a.textContent+' '+chapters[i].textContent).toLowerCase();
    a.hidden=!terms.every(t=>words.includes(t));if(!a.hidden)count++;
  });
  for(const part of $('contents').children)part.hidden=!part.querySelector('a:not([hidden])');
  $('noresults').hidden=count>0;
 }
 const toggle=document.createElement('button');
 toggle.id='toggle';toggle.setAttribute('aria-controls','contents');
 toggle.onclick=()=>{
   const open=$('contents').classList.toggle('open');
   toggle.setAttribute('aria-expanded',String(open));toggle.textContent=open?'Close －':'Contents ＋';
 };
 $('contents').before(toggle);
 toggle.textContent='Contents ＋';toggle.setAttribute('aria-expanded','false');
 document.body.classList.add('enhanced');
 query.oninput=()=>{filter();if(!$('contents').classList.contains('open'))toggle.click();};
 query.onkeydown=e=>{
  if(e.key==='Enter')$('contents').querySelector('a:not([hidden])')?.click();
  if(e.key==='Escape'){query.value='';filter();query.blur();}
 };
 for(const a of links)a.addEventListener('click',()=>{if(location.hash===a.hash)show();query.blur();});
 window.addEventListener('hashchange',show);window.addEventListener('load',show,{once:true});show();
})();
