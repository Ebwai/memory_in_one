import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {previousWindowsTodoDefinition as previous, todoDefinition} from "@workspace/todo-list";
import {withTodoRegistrationCompatibility} from "../../apps/desktop/dist/host/todo-registration.js";
const archive=".build/release/server_application/ubuntu/server_ubuntu_v1.3.7/workspace-server-ubuntu-v1.3.7.tar.gz";
const registration=definition=>({definition,enabled:true,fingerprint:createHash("sha256").update(JSON.stringify(definition)).digest("hex")});
const request={domainId:"system.domains",recordId:"builtin.todo",operationId:"builtin-todo-upgrade-1.3.8",value:registration(previous)};
test("Only retry the exact rejected 1.3.8 registration",async()=>{
  const rejected={status:"rejected",message:"待办程序声明不兼容。"};
  for(const input of [{...request,value:registration({...previous,actions:["delete"]})},{...request,value:{...request.value,fingerprint:"0".repeat(64)}},{...request,domainId:"other"}]){
    let count=0;
    const remote=withTodoRegistrationCompatibility({upload:async()=>{count++;return rejected}});
    assert.equal(await remote.upload(input),rejected);
    assert.equal(count,1);
  }
});
test("Reproduce with the archived 1.3.7 server registry handler",{skip:!existsSync(archive)},async()=>{
 const temp=mkdtempSync("tests/v1.3.8/server-check-");
 try{
  execFileSync("tar",["-xzf",archive,"-C",temp],{windowsHide:true});
  const {WorkspaceSync}=await import(pathToFileURL(join(temp,"workspace-server-ubuntu-v1.3.7/apps/server/dist/composition/workspace-sync.js")));
  const handler=await new WorkspaceSync(temp).handler(null,"test","system.domains");
  const base=registration(todoDefinition);
  handler.validate(base,null,true);
  assert.throws(()=>handler.validate(request.value,base,false),/待办程序声明不兼容/);
  const ids=[];
  const remote=withTodoRegistrationCompatibility({upload:async input=>{
    try{handler.validate(input.value,base,false)}catch(error){return {status:"rejected",message:error.message}}
    assert.deepEqual(input.value,base);
    ids.push(input.operationId);
    return {status:"accepted"};
  }});
  for(let i=0;i<2;i++)assert.equal((await remote.upload(request)).status,"accepted");
  assert.equal(ids[0],ids[1]);
  assert.notEqual(ids[0],request.operationId);
 }finally{rmSync(temp,{recursive:true,force:true,maxRetries:3})}
});
import {randomUUID} from "node:crypto";
import {resolve} from "node:path";
import {DomainRegistry,SyncEngine,WorkspaceInitialization} from "@workspace/core";
import {FileExtensionPrograms,HttpSyncRemote,HttpWorkspaceLocation,SqliteLocalStore} from "@workspace/adapters";
test("A rejected upgrade queued on disk can be acknowledged by 1.3.7",{skip:!existsSync(archive)},async()=>{
 const temp=resolve(mkdtempSync("tests/v1.3.8/sync-check-"));
 let store,server;
 try{
  execFileSync("tar",["-xzf",archive,"-C",temp],{windowsHide:true});
  const {startWorkspaceServer}=await import(pathToFileURL(join(temp,"workspace-server-ubuntu-v1.3.7/apps/server/dist/transport/server.js")));
  const token=randomUUID();
  server=await startWorkspaceServer({directory:join(temp,"authority"),token});
  const client=new HttpWorkspaceLocation(server.url,token);
  const {workspace}=await new WorkspaceInitialization(client,randomUUID,()=>new Date().toISOString()).create({creationId:"sync-test",name:"测试"});
  const id=workspace.workspaceId;
  store=await SqliteLocalStore.open({databasePath:join(temp,"local.sqlite")});
  const registry=new DomainRegistry(id,store,new FileExtensionPrograms(join(temp,"programs")));
  const remote=new HttpSyncRemote(server.url,token);
  const engine=r=>new SyncEngine(workspace,store,r,()=>({attributes:{enabled:["enabled","removed"],name:["displayName"],program:["definition","fingerprint"]},validate:()=>{}}));
  await registry.register(todoDefinition,"register");
  await registry.setEnabled("builtin.todo",true,"enable");
  assert.deepEqual(await engine(remote).run(),[]);
  await registry.register(previous,request.operationId);
  assert.deepEqual(await engine(remote).run(),["待办程序声明不兼容。"]);
  assert.equal((await store.syncSummary(id)).pending,1);
  assert.deepEqual(await engine(withTodoRegistrationCompatibility(remote)).run(),[]);
  assert.equal((await store.syncSummary(id)).pending,0);
  assert.deepEqual((await registry.get("builtin.todo")).definition,todoDefinition);
  assert.equal((await registry.get("builtin.todo")).enabled,true);
 }finally{
  await store?.close();await server?.close();
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
 }
});
