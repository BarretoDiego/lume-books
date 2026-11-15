import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {enrichCatalog} from './catalog.mjs';
import {shelfOf,matchesStatusFilter} from '../src/types.ts';

test('other languages have their own shelf while comics and Zero retain their sections',()=>{
 for(const [language,want] of [['pt','books'],['pt-BR','books'],['pt-br','books'],['en','languages'],['fr','languages'],['zh','languages'],['pt-PT','languages']])assert.equal(shelfOf({volume:1,language}),want);
 assert.equal(shelfOf({volume:'hq',language:'en'}),'comics');
 assert.equal(shelfOf({volume:'technical',language:'en'}),'technical');
});

test('download filters include books being read and owned books remain pending without a digital file',()=>{
 assert.equal(matchesStatusFilter({status:'reading',filePresent:true},'downloaded'),true);
 assert.equal(matchesStatusFilter({status:'read',filePresent:false},'pending'),true);
 assert.equal(matchesStatusFilter({status:'read',filePresent:true,ownedPhysical:true},'owned'),true);
 assert.equal(matchesStatusFilter({status:'downloaded',filePresent:true},'pending'),false);
});

test('actual files correct stale download claims without discarding reading, ownership or notes',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'availability-'));
 try{
  await mkdir(path.join(root,'livros'));await mkdir(path.join(root,'_catalogo'));
  await writeFile(path.join(root,'livros/book.epub'),'fixture');
  await writeFile(path.join(root,'_catalogo/downloads.json'),JSON.stringify({items:[{id:'v1-1',path:'livros/book.epub',language:'pt-BR',quality:{structurallyValid:false,readingResourcesPresent:true,missingResources:['_page_map_.xml']}}]}));
  const books=[{id:'v1-1',title:'Livro',author:'Autoria',language:'en',initialStatus:'pending'},{id:'v1-2',title:'Outro',author:'Autoria',language:'pt',initialStatus:'pending'}];
  let result=await enrichCatalog(root,root,books,{books:{'v1-1':{status:'pending',notes:'Manter'},'v1-2':{status:'downloaded',notes:'Também manter'}}});
  assert.equal(result[0].status,'downloaded');assert.equal(result[0].language,'pt-BR');assert.equal(result[0].downloadStatus,'downloaded');assert.equal(result[0].notes,'Manter');
  assert.equal(result[1].status,'pending');assert.equal(result[1].downloadStatus,'pending');assert.equal(result[1].manualStatus,'downloaded');assert.equal(result[1].notes,'Também manter');
  for(const status of ['reading','read','owned']){
   result=await enrichCatalog(root,root,books,{books:{'v1-2':{status,notes:'Pessoal'}}});
   assert.equal(result[1].status,status);assert.equal(result[1].downloadStatus,'pending');assert.equal(result[1].notes,'Pessoal');
  }
 }finally{await rm(root,{recursive:true,force:true});}
});
