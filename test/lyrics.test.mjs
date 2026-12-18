import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const {timedWords,parseLrc}=createRequire(import.meta.url)('../desktop/electron/music.cjs');
const lrc='[ar:x]\n[00:05.50]one\n[00:09.00][00:20.00]again\n[00:12.00]\n[01:02.25]four';
test('lyrics with times are read in order',()=>{
  assert.deepEqual(parseLrc(lrc).map(l=>[l.at,l.text]),[[5.5,'one'],[9,'again'],[12,'♪'],[20,'again'],[62.25,'four']]);
});
test('only the same recording is used, and only title and singer are sent',async()=>{
  const asked=[];
  const get=async url=>{asked.push(decodeURIComponent(url));return {ok:true,json:async()=>[{duration:150,syncedLyrics:'[00:01.00]wrong'},{duration:201,syncedLyrics:lrc}]};};
  const song={title:'Song (Official Video)',artist:'Singer - Topic',seconds:200};
  assert.equal((await timedWords(song,get)).length,5);
  assert.equal(asked[0],'https://lrclib.net/api/search?track_name=Song&artist_name=Singer');
  assert.deepEqual(await timedWords({...song,seconds:170},get),[]);
  assert.deepEqual(await timedWords(song,async()=>{throw Error('offline');}),[]);
});
