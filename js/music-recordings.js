import {songQuery,lookupText,normalizeSearch} from './music-match.js';
// Confirmed recording pages supplement live searches; page-backed sources are
// resolved at download time so expiring player addresses are never cached here.
const recordings=[
 ...[
  ['Eminem','Mockingbird','FjVjHkezTIM'],
  ['Шугар','Німесил','f2-MU-G9QaM'],
  ['Земфира','Искала','eN_YiZ4uBe8'],
  ['PIZZA','Оружие','NsSDIP4au5g'],
  ['Муслим Магомаев','Синяя вечность','B0N441n9JjY'],
  ['Ислам Итляшев','Лиса','RKEZRnbyBy8']
 ].map(([artist,title,video])=>({artist,title,official:true,sources:[{provider:'youtubeMusic',url:'https://www.youtube.com/watch?v='+video,official:true}]})),
 {title:'Blues of Shichiten Battou',artist:'THE PINBALLS',duration:190,official:true,sources:[{provider:'youtubeMusic',url:'https://www.youtube.com/watch?v=Z2Sc1X_v5wY',official:true}]},
 {title:'Give Me Everything (feat. Nayer)',artist:'Pitbull, AFROJACK, Ne-Yo, Nayer',duration:253,official:true,sources:[{provider:'youtubeMusic',url:'https://www.youtube.com/watch?v=KVuMAM80PIA',official:true}]},
 {title:'Jessica - Single Version',artist:'Schmalgauzen',duration:203.3,official:false,sources:[{provider:'hitmusic',url:'https://hit.music2019.su/track/3158',official:false}]}
];
export function songLookup(query){
 const text=lookupText(query),match=songQuery(text),key=normalizeSearch(text);
 const matches=recordings.filter(t=>match({title:t.title,artist:''})>0);
 if(matches.length===1&&key.length>=5&&Math.abs(normalizeSearch(matches[0].title).length-key.length)<=2)return matches[0].title;
 return text;
}
export function recordingSources(query){
 if(!normalizeSearch(query))return [];
 const match=songQuery(query);
 return recordings.filter(track=>match(track)>0).map(track=>({...track,catalog:true,metadataScore:2,sources:track.sources.map(source=>({...source}))}));
}
