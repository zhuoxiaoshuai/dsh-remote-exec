import { ViewStateStore } from '../src/workspace/view-state.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moveNodes, canMoveNodes, indexTree, parseTree, connectionOrder, nearestGroupPath } from '../src/workspace/connection-tree.ts'
import { ConnectionTreeStore } from '../src/workspace/connection-tree-store.ts'
import { ConnectionStore } from '../src/connection-store.ts'
const c = serviceId => ({ kind: 'connection', serviceId })
const f = (id, children = []) => ({ kind: 'folder', id, name: id, children })
const tree = roots => ({ version: 1, revision: 0, roots })
test('batch move keeps tree order and does not mutate input', () => {
 const original = tree([c('a'), f('x', [c('b')]), c('c')])
 const next = moveNodes(original, [c('c'), c('a')], 'x', c('b'))
 assert.deepEqual(connectionOrder(next.roots), ['a','c','b'])
 assert.deepEqual(connectionOrder(original.roots), ['a','b','c'])
})
test('subtree depth, cycles, duplicates, sibling name collisions and anchors are rejected', () => {
 const original = tree([f('a', [f('b', [f('c', [f('e')])])]), f('d')])
 assert.throws(() => moveNodes(original, [f('a')], 'd', null), /DEPTH/)
 assert.throws(() => moveNodes(original, [f('a')], 'c', null), /CYCLE/)
 assert.throws(() => indexTree(tree([c('a'), c('a')])), /DUPLICATE/)
 assert.throws(() => indexTree(tree([f('same'), { ...f('other'), name:'SAME' }])), /NAME_CONFLICT/)
 assert.throws(() => moveNodes(tree([c('a'),c('b')]), [c('a')], null, c('missing')), /ANCHOR/)
 assert.throws(() => parseTree({version:1, revision:0, roots:[{kind:'folder',id:'a',name:'x',children:{}}]}), /INVALID/)
})
test('canMoveNodes agrees with moveNodes on legal, cyclic, deep, missing anchor and name collision cases', () => {
 const open = tree([c('a'), f('d'), f('x', [f('y')])])
 const legal = [[[c('a')], 'd', null], [[c('a')], null, f('x')], [[f('x')], null, c('a')], [[f('y')], 'd', null]]
 for (const [refs, parentId, before] of legal) {
  assert.equal(canMoveNodes(open, refs, parentId, before), true)
  assert.doesNotThrow(() => moveNodes(open, refs, parentId, before))
 }
 const fourLevels = tree([f('a', [f('b', [f('c')])]), f('d')])
 assert.equal(canMoveNodes(fourLevels, [f('a')], 'd', null), true)
 assert.doesNotThrow(() => moveNodes(fourLevels, [f('a')], 'd', null))
 const deep = tree([c('z'), f('a', [f('b', [f('c', [f('e')])])]), f('d'), f('host', [f('SAME')]), f('same')])
 const rejected = [
  [[f('a')], 'd', null],              // 子树超深
  [[f('a')], 'c', null],              // 移入自己的后代
  [[f('d')], 'd', null],              // 移入自身
  [[c('z')], null, c('missing')],     // 锚点不存在
  [[c('z')], null, c('z')],           // 锚点是被移动项
  [[f('d')], 'missing', null],        // 父级不存在
  [[f('same')], 'host', null],        // 同级重名（忽略大小写）
 ]
 for (const [refs, parentId, before] of rejected) {
  assert.equal(canMoveNodes(deep, refs, parentId, before), false)
  assert.throws(() => moveNodes(deep, refs, parentId, before))
 }
 // 复用外部 index 与内部自建 index 结论一致。
 const index = indexTree(open)
 assert.equal(canMoveNodes(open, [c('a')], 'd', null, index), true)
 assert.equal(canMoveNodes(open, [f('x')], 'x', null, index), false)
})
// 固定种子的属性测试：随机合法树 + 随机选择/父级/锚点，逐组比对轻量预校验与完整移动的结论。
test('canMoveNodes matches moveNodes on seeded random trees and selections', () => {
 const SEED = 20261106
 let state = SEED
 const rand = () => {
  state = (state + 0x6D2B79F5) | 0
  let t = Math.imul(state ^ (state >>> 15), state | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
 }
 const pick = list => list[Math.floor(rand() * list.length)]
 const NAMES = ['n1', 'N1', 'n2', '项目']
 // 生成合法树：文件夹最多 4 层，同一层级名称忽略大小写不重复，节点数 <= 10。
 const makeTree = () => {
  let folders = 0, connections = 0
  const build = (depth, siblingNames) => {
   const nodes = []
   const size = 1 + Math.floor(rand() * 3)
   for (let index = 0; index < size && folders + connections < 10; index++) {
    if (depth < 2 && rand() < 0.5) {
     let name = pick(NAMES)
     if (siblingNames.has(name.toLowerCase())) name = `f${folders + 1}`
     if (siblingNames.has(name.toLowerCase())) continue
     siblingNames.add(name.toLowerCase())
     folders += 1
     nodes.push({ kind: 'folder', id: `f${folders}`, name, children: build(depth + 1, new Set()) })
    } else {
     connections += 1
     nodes.push(c(`s${connections}`))
    }
   }
   return nodes
  }
  return tree(build(0, new Set()))
 }
 const flatten = nodes => nodes.flatMap(node => [node, ...(node.kind === 'folder' ? flatten(node.children) : [])])
 const refOf = node => node.kind === 'folder' ? f(node.id) : c(node.serviceId)
 let allowedCount = 0, deniedCount = 0
 for (let iteration = 0; iteration < 200; iteration++) {
  const value = makeTree()
  const all = flatten(value.roots)
  const roll = rand()
  const refs = roll < 0.06 ? []
   : roll < 0.12 ? Array.from({ length: 65 }, (_, index) => c(`s${index + 1}`))
   : Array.from({ length: 1 + Math.floor(rand() * 2) }, () => refOf(pick(all)))
  // 重复键：同一节点被选两次。
  if (refs.length > 1 && rand() < 0.1) refs.push(refs[0])
  const parentRoll = rand(), parentNode = pick(all)
  const parentId = parentRoll < 0.3 ? null
   : parentRoll < 0.38 ? 'missing'
   : parentNode.kind === 'folder' ? parentNode.id : parentNode.serviceId
  const anchorRoll = rand(), anchorNode = pick(all)
  const before = anchorRoll < 0.35 ? null
   : anchorRoll < 0.44 ? { kind: 'connection', serviceId: 'missing' }
   : refOf(anchorNode)
  const snapshot = JSON.stringify(value)
  let threw = false
  try { moveNodes(value, refs, parentId, before) } catch { threw = true }
  assert.equal(JSON.stringify(value), snapshot, `moveNodes 不应修改输入（seed=${SEED} iteration=${iteration}）`)
  assert.equal(canMoveNodes(value, refs, parentId, before), !threw,
   `seed=${SEED} iteration=${iteration} case=${JSON.stringify({ refs, parentId, before })} tree=${snapshot}`)
  if (threw) deniedCount += 1; else allowedCount += 1
 }
 // 随机分布要同时覆盖放行与拒绝，避免退化成单边断言。
 assert.ok(allowedCount > 0 && deniedCount > 0, `随机用例应同时覆盖放行与拒绝（放行 ${allowedCount} / 拒绝 ${deniedCount}）`)
})
test('store commits revisions, survives reload, rejects stale writes and promotes children by default', t => {
 const dir = mkdtempSync(join(tmpdir(), 'tree-')); t.after(() => rmSync(dir, {recursive:true,force:true}))
 const path = join(dir,'tree.json'), store = new ConnectionTreeStore(path)
 store.reconcile(['a','b'])
 let snap = store.snapshot()
 snap = store.mutate('createFolder', {expectedRevision:snap.tree.revision,parentId:null,name:'  项目  '})
 const folder = snap.tree.roots.find(n => n.kind === 'folder')
 snap = store.mutate('move', {expectedRevision:snap.tree.revision,nodes:[c('a')],parentId:folder.id,before:null})
 const disk = readFileSync(path,'utf8')
 assert.throws(() => store.mutate('createFolder', {expectedRevision:0,parentId:null,name:'x'}), /REVISION/)
 assert.equal(readFileSync(path,'utf8'),disk)
 // 默认删除只移除分组，子项按原顺序提升到上一级。
 const promoted = store.mutate('deleteFolder', {expectedRevision:snap.tree.revision,id:folder.id})
 assert.equal(promoted.tree.roots.some(n => n.kind === 'folder'), false)
 assert.equal(connectionOrder(promoted.tree.roots).includes('a'), true)
 const reload = new ConnectionTreeStore(path); reload.reconcile(['a','b']); assert.deepEqual(reload.snapshot(),promoted)
 reload.reconcile(['b']); assert.equal(connectionOrder(reload.snapshot().tree.roots).includes('a'),false)
})
test('folder deletion removes the whole subtree only when withChildren is true', t => {
 const dir = mkdtempSync(join(tmpdir(), 'tree-')); t.after(() => rmSync(dir, {recursive:true,force:true}))
 const store = new ConnectionTreeStore(join(dir,'tree.json'))
 store.reconcile(['a'])
 let snap = store.mutate('createFolder', {expectedRevision:store.snapshot().tree.revision,parentId:null,name:'外层'})
 const outer = snap.tree.roots.find(n => n.kind === 'folder')
 snap = store.mutate('createFolder', {expectedRevision:snap.tree.revision,parentId:outer.id,name:'内层'})
 const inner = snap.tree.roots.find(n => n.kind === 'folder').children.find(n => n.kind === 'folder')
 snap = store.mutate('move', {expectedRevision:snap.tree.revision,nodes:[c('a')],parentId:inner.id,before:null})
 // 不带 withChildren：外层消失，内层与连接一起提升。
 const promoted = store.mutate('deleteFolder', {expectedRevision:snap.tree.revision,id:outer.id})
 assert.equal(promoted.tree.roots.some(n => n.kind === 'folder' && n.name === '外层'), false)
 assert.equal(promoted.tree.roots.some(n => n.kind === 'folder' && n.name === '内层'), true)
 assert.deepEqual(connectionOrder(promoted.tree.roots), ['a'])
 // 带 withChildren：整棵子树消失。
 const cleared = store.mutate('deleteFolder', {expectedRevision:promoted.tree.revision,id:inner.id,withChildren:true})
 assert.deepEqual(cleared.tree.roots, [])
})
test('folder create and rename reject duplicate and empty names', t => {
 const dir = mkdtempSync(join(tmpdir(), 'tree-')); t.after(() => rmSync(dir, {recursive:true,force:true}))
 const store = new ConnectionTreeStore(join(dir,'tree.json'))
 store.reconcile([])
 const first = store.mutate('createFolder', {expectedRevision:0, parentId:null, name:'项目'})
 const folder = first.tree.roots.find(n => n.kind === 'folder')
 assert.throws(() => store.mutate('createFolder', {expectedRevision:first.tree.revision, parentId:null, name:' 项目 '}), /NAME_CONFLICT/)
 assert.throws(() => store.mutate('createFolder', {expectedRevision:first.tree.revision, parentId:null, name:'   '}), /INVALID_NAME/)
 const second = store.mutate('createFolder', {expectedRevision:first.tree.revision, parentId:null, name:'环境'})
 assert.throws(() => store.mutate('renameFolder', {expectedRevision:second.tree.revision, id:folder.id, name:'环境'}), /NAME_CONFLICT/)
})
test('folder names use 80 code points and NFC consistently with the client', t => {
 const dir = mkdtempSync(join(tmpdir(), 'tree-')); t.after(() => rmSync(dir, {recursive:true,force:true}))
 const store = new ConnectionTreeStore(join(dir,'tree.json'))
 store.reconcile([])
 const eighty = 'a'.repeat(80)
 const first = store.mutate('createFolder', {expectedRevision:0, parentId:null, name:eighty})
 assert.equal(first.tree.roots[0].name, eighty)
 assert.throws(() => store.mutate('createFolder', {expectedRevision:first.tree.revision, parentId:null, name:'a'.repeat(81)}), /INVALID_NAME/)
 const emoji = store.mutate('createFolder', {expectedRevision:first.tree.revision, parentId:null, name:'😀'.repeat(80)})
 assert.equal(emoji.tree.roots[1].name, '😀'.repeat(80))
 const composed = store.mutate('createFolder', {expectedRevision:emoji.tree.revision, parentId:null, name:'e\u0301'})
 assert.equal(composed.tree.roots[2].name, '\u00e9')
 assert.throws(() => store.mutate('createFolder', {expectedRevision:composed.tree.revision, parentId:null, name:'\u00e9'}), /NAME_CONFLICT/)
})
test('corrupt directory is preserved read-only', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'); writeFileSync(path,'broken')
 const store=new ConnectionTreeStore(path); store.reconcile(['a'])
 assert.equal(store.snapshot().writable,false); assert.equal(readFileSync(path,'utf8'),'broken')
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:0,parentId:null,name:'x'}),/READ_ONLY/)
})

test('failed atomic replacement leaves memory unchanged and later writes can succeed', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), store=new ConnectionTreeStore(path)
 store.reconcile(['a']); const before=store.snapshot()
 rmSync(path); mkdirSync(path)
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:before.tree.revision,parentId:null,name:'x'}))
 assert.deepEqual(store.snapshot(),before)
 rmSync(path,{recursive:true})
 const reloaded=new ConnectionTreeStore(path); reloaded.reconcile(['a'])
 const after=reloaded.mutate('createFolder',{expectedRevision:before.tree.revision,parentId:null,name:'x'})
 assert.equal(after.tree.revision,before.tree.revision+1)
})

test('list preferences remain viewport-local and migrate legacy modes on write', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'views.json'), views=new ViewStateStore(path)
 views.update('one',{primary:'a',secondary:'b',focused:'b',ratio:61},['a','b'])
 // 旧客户端仍在写 auto / pinned / floating；写入时统一归一化成两态，并去重 expanded。
 views.updateList('one',{mode:'pinned',expanded:['f','f']})
 views.updateList('two',{mode:'floating',expanded:[]})
 views.updateList('three',{mode:'auto',expanded:['x']})
 views.update('one',{primary:'b',ratio:50},['a','b'])
 const loaded=new ViewStateStore(path).snapshot(['a','b'])
 assert.equal(loaded.views.one.primary,'b')
 assert.deepEqual(loaded.listPreferences.one,{mode:'docked',expanded:['f']})
 assert.deepEqual(loaded.listPreferences.two,{mode:'collapsed',expanded:[]})
 assert.deepEqual(loaded.listPreferences.three,{mode:'docked',expanded:['x']})
 assert.deepEqual(loaded.defaultListPreferences,{mode:'docked',expanded:['x']})
 assert.throws(()=>views.updateList('__proto__',{mode:'auto',expanded:[]}))
})
test('legacy view-state files migrate on read and unknown modes fall back to docked', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'views.json')
 writeFileSync(path, JSON.stringify({ version:1, views:{}, defaultListPreferences:{mode:'floating',expanded:['z']}, listPreferences:{
  // 三种旧值 + 未知值 + 损坏项：逐个迁移/兜底，不因单条坏数据丢弃整个文件。
  pinned:{mode:'pinned',expanded:['a']},
  floating:{mode:'floating',expanded:['b']},
  auto:{mode:'auto',expanded:[]},
  unknown:{mode:'sideways',expanded:['c']},
  broken:{mode:'pinned',expanded:'no'},
 } }))
 const loaded=new ViewStateStore(path).snapshot([])
 assert.deepEqual(loaded.listPreferences.pinned,{mode:'docked',expanded:['a']})
 assert.deepEqual(loaded.listPreferences.floating,{mode:'collapsed',expanded:['b']})
 assert.deepEqual(loaded.listPreferences.auto,{mode:'docked',expanded:[]})
 assert.deepEqual(loaded.listPreferences.unknown,{mode:'docked',expanded:['c']})
 assert.equal(loaded.listPreferences.broken, undefined, '损坏项丢弃，不影响其他条目')
 assert.deepEqual(loaded.defaultListPreferences,{mode:'collapsed',expanded:['z']})
})

test('tree instances reread under the lock and reject stale or externally changed files', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-instances-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), first=new ConnectionTreeStore(path), second=new ConnectionTreeStore(path)
 first.reconcile(['a'])
 assert.throws(()=>second.reconcile(['b']),/TREE_FILE_CHANGED/)
 assert.deepEqual(connectionOrder(JSON.parse(readFileSync(path,'utf8')).roots),['a'])
 const stale=new ConnectionTreeStore(path), winner=new ConnectionTreeStore(path)
 stale.reconcile(['a'])
 winner.reconcile(['a'])
 const before=readFileSync(path,'utf8')
 winner.mutate('createFolder',{expectedRevision:stale.snapshot().tree.revision,parentId:null,name:'winner'})
 const changed=readFileSync(path,'utf8')
 assert.throws(()=>stale.mutate('createFolder',{expectedRevision:1,parentId:null,name:'stale'}),/TREE_FILE_CHANGED/)
 assert.equal(readFileSync(path,'utf8'),changed)
 assert.notEqual(changed,before)
})

test('external rewrite conflicts once, then memory adopts the disk version', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-external-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), first=new ConnectionTreeStore(path)
 first.reconcile(['a'])
 const store=new ConnectionTreeStore(path)
 store.reconcile(['a'])
 const external=JSON.parse(readFileSync(path,'utf8'))
 external.revision+=1
 external.roots.push({kind:'folder',id:'external-folder',name:'外部分组',children:[]})
 writeFileSync(path,JSON.stringify(external))
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:external.revision,parentId:null,name:'blocked'}),/TREE_FILE_CHANGED/)
 // 冲突后内存已切到外部版本，读取就能看到外部改动。
 assert.deepEqual(connectionOrder(store.snapshot().tree.roots),['a'])
 assert.equal(store.snapshot().tree.roots.some(node=>node.kind==='folder'&&node.name==='外部分组'),true)
 // 第二次操作在外部状态上继续，不丢外部改动。
 store.reconcile(['a'])
 const recovered=store.mutate('createFolder',{expectedRevision:external.revision,parentId:null,name:'recovered'})
 assert.equal(recovered.tree.roots.find(node=>node.kind==='folder'&&node.name==='recovered').name,'recovered')
 const disk=JSON.parse(readFileSync(path,'utf8'))
 assert.deepEqual(connectionOrder(disk.roots),['a'])
 assert.equal(disk.roots.some(node=>node.kind==='folder'&&node.name==='外部分组'),true)
 assert.equal(disk.roots.some(node=>node.kind==='folder'&&node.name==='recovered'),true)
})

test('external tree with unknown connections stays read-only and is not overwritten', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-external-unknown-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), first=new ConnectionTreeStore(path)
 first.reconcile(['a'])
 const store=new ConnectionTreeStore(path)
 store.reconcile(['a'])
 const external=JSON.parse(readFileSync(path,'utf8'))
 external.revision+=1
 external.roots.push({kind:'connection',serviceId:'ghost'})
 writeFileSync(path,JSON.stringify(external))
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:external.revision,parentId:null,name:'blocked'}),/TREE_FILE_CHANGED/)
 assert.equal(store.snapshot().writable,false,'未知连接必须让树保持只读')
 assert.match(store.snapshot().warning,/未知连接/)
 assert.deepEqual(connectionOrder(store.snapshot().tree.roots),['a'],'不得接纳未知节点')
 const preserved=readFileSync(path,'utf8')
 store.reconcile(['a'])
 assert.equal(readFileSync(path,'utf8'),preserved,'只读后同步不得覆盖外部文件')
 assert.deepEqual(connectionOrder(JSON.parse(preserved).roots),['a','ghost'],'外部节点必须原样保留')
})

test('external invalid json marks the tree read-only instead of writable', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-external-broken-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), first=new ConnectionTreeStore(path)
 first.reconcile(['a'])
 const store=new ConnectionTreeStore(path)
 store.reconcile(['a'])
 writeFileSync(path,'{not-json')
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:1,parentId:null,name:'blocked'}),/TREE_FILE_CHANGED/)
 assert.equal(store.snapshot().writable,false,'非法 JSON 不得继续显示可写')
 assert.match(store.snapshot().warning,/损坏/)
 store.reconcile(['a'])
 assert.equal(readFileSync(path,'utf8'),'{not-json','只读后不得覆盖外部文件')
})

test('external deletion marks the tree read-only instead of writable', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-external-deleted-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json'), first=new ConnectionTreeStore(path)
 first.reconcile(['a'])
 const store=new ConnectionTreeStore(path)
 store.reconcile(['a'])
 rmSync(path)
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:1,parentId:null,name:'blocked'}),/TREE_FILE_CHANGED/)
 assert.equal(store.snapshot().writable,false,'外部删除后不得继续显示可写')
 assert.match(store.snapshot().warning,/删除/)
 store.reconcile(['a'])
 assert.equal(existsSync(path),false,'只读后不得重建外部已删除的文件')
})

test('a live child process keeps the tree lock while a crashed owner is reclaimed', async t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-child-lock-')); const path=join(dir,'tree.json')
 const store=new ConnectionTreeStore(path); store.reconcile([])
 const lockUrl=pathToFileURL(join(process.cwd(),'src/foundation/file-lock.ts')).href
 const source=`import { withFileLock } from ${JSON.stringify(lockUrl)}; withFileLock(${JSON.stringify(path)},()=>{ console.log('ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0) })`
 const child=spawn(process.execPath,['--experimental-transform-types','--input-type=module','-e',source],{stdio:['ignore','pipe','pipe'],windowsHide:true})
 let exited=false
 child.on('exit',()=>{exited=true})
 t.after(async()=>{if(!exited){child.kill();await once(child,'exit')}rmSync(dir,{recursive:true,force:true})})
 await once(child.stdout,'data')
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:0,parentId:null,name:'blocked'}),/FILE_LOCKED/,'持有者存活时不得抢锁')
 child.kill();await once(child,'exit');exited=true
 assert.equal(existsSync(`${path}.lock`),true)
 const snapshot=store.mutate('createFolder',{expectedRevision:0,parentId:null,name:'recovered'})
 assert.equal(snapshot.tree.roots[0].name,'recovered','持有者崩溃后必须能自动回收陈旧锁')
 assert.equal(existsSync(`${path}.lock`),false,'回收后操作结束必须释放锁')
})

test('connection saves reject another instance update without replacing it', t => {
 const dir=mkdtempSync(join(tmpdir(),'connection-instances-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const row=id=>({id,name:id,type:'ssh',host:'host.test',port:22,user:'root',passwordAuth:false})
 const seed=new ConnectionStore('conversation',dir); seed.save([row('one')])
 const stale=new ConnectionStore('conversation',dir), winner=new ConnectionStore('conversation',dir)
 stale.load();winner.load();winner.save([row('one'),row('two')])
 const disk=readFileSync(seed.path,'utf8')
 assert.throws(()=>stale.save([row('replacement')]),/CONNECTION_FILE_CHANGED/)
 assert.throws(()=>stale.remove(),/CONNECTION_FILE_CHANGED/)
 assert.equal(readFileSync(seed.path,'utf8'),disk)
 assert.deepEqual(winner.load().map(item=>item.id),['one','two'])
})

test('two-level placement creates cluster and namespace folders with connections as leaves', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-placement-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 // 第一层身份按集群、第二层身份按命名空间；name 是「数据中心 / 集群」「项目 / 命名空间」。
 const p2=(cluster,namespace,clusterName=cluster,namespaceName=namespace)=>({cluster:{key:cluster,name:clusterName},namespace:{key:namespace,name:namespaceName}})
 store.reconcile([{id:'finos-1',placement:p2('cl-1','ns-1','金融os / sy-main03','npl / npl-dev')}])
 let roots=store.snapshot().tree.roots
 assert.equal(roots.length,1)
 const clusterFolder=roots[0]
 assert.deepEqual(clusterFolder.group.path,['cl-1'])
 assert.equal(clusterFolder.name,'金融os / sy-main03')
 const namespaceFolder=clusterFolder.children[0]
 assert.deepEqual(namespaceFolder.group.path,['cl-1','ns-1'])
 assert.equal(namespaceFolder.name,'npl / npl-dev')
 assert.deepEqual(namespaceFolder.children,[{kind:'connection',serviceId:'finos-1'}])
 // 同集群同命名空间复用目录；同集群不同命名空间共享第一层。
 store.reconcile([
  {id:'finos-1',placement:p2('cl-1','ns-1','金融os / sy-main03','npl / npl-dev')},
  {id:'finos-2',placement:p2('cl-1','ns-1','金融os / sy-main03','npl / npl-dev')},
  {id:'finos-3',placement:p2('cl-1','ns-2','金融os / sy-main03','npl / npl-test')},
 ])
 roots=store.snapshot().tree.roots
 assert.equal(roots.length,1)
 assert.equal(roots[0].children.length,2)
 const dev=roots[0].children.find(n=>n.group.path[1]==='ns-1')
 assert.deepEqual(connectionOrder(dev.children),['finos-1','finos-2'])
})

test('renamed or moved auto folder is reused by marker and existing nodes stay put', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-placement-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 const p2=(cluster,namespace)=>({cluster:{key:cluster,name:cluster},namespace:{key:namespace,name:namespace}})
 const placement=p2('cl-1','ns-1')
 store.reconcile([{id:'finos-1',placement}])
 let snap=store.snapshot()
 const clusterFolder=snap.tree.roots[0], namespaceFolder=clusterFolder.children[0]
 snap=store.mutate('renameFolder',{expectedRevision:snap.tree.revision,id:namespaceFolder.id,name:'自定义目录'})
 snap=store.mutate('createFolder',{expectedRevision:snap.tree.revision,parentId:null,name:'手工'})
 const manual=snap.tree.roots.find(n=>n.kind==='folder'&&n.group===undefined)
 snap=store.mutate('move',{expectedRevision:snap.tree.revision,nodes:[f(namespaceFolder.id)],parentId:manual.id,before:null})
 // 第二条同目标连接按归属标记找到已改名、已移动的目录，不把它搬回第一层。
 store.reconcile([{id:'finos-1',placement},{id:'finos-2',placement}])
 snap=store.snapshot()
 const moved=snap.tree.roots.flatMap(n=>n.kind==='folder'?n.children:[]).find(n=>n.group?.path?.[1]==='ns-1')
 assert.equal(moved.name,'自定义目录')
 assert.deepEqual(connectionOrder(moved.children),['finos-1','finos-2'])
 assert.equal(snap.tree.roots[0].children.length,0,'第一层目录不应被重建或接管')
})

test('sync never relocates or recycles existing nodes; empty folders are kept', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-placement-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 const p2=(cluster,namespace)=>({cluster:{key:cluster,name:cluster},namespace:{key:namespace,name:namespace}})
 store.reconcile([{id:'finos-1',placement:p2('cl-1','ns-1')}])
 let snap=store.snapshot()
 const oldFolder=snap.tree.roots[0].children[0]
 // 目标变更只影响新连接；已存在连接不被搬动，也不为新目标重建到它名下。
 store.reconcile([
  {id:'finos-1',placement:p2('cl-2','ns-2')},
  {id:'finos-2',placement:p2('cl-2','ns-2')},
 ])
 snap=store.snapshot()
 assert.deepEqual(oldFolder.children.map(n=>n.serviceId),['finos-1'])
 assert.equal(snap.tree.roots.find(n=>n.group?.path?.[0]==='cl-2').children[0].children[0].serviceId,'finos-2')
 // 手动把已归类连接移走后，同步不会把它拉回。
 snap=store.mutate('move',{expectedRevision:snap.tree.revision,nodes:[c('finos-1')],parentId:null,before:null})
 store.reconcile([{id:'finos-1',placement:p2('cl-1','ns-1')}])
 assert.equal(connectionOrder(store.snapshot().tree.roots).includes('finos-1'),true)
 // 连接全部移除后空目录保留。
 store.reconcile([])
 assert.equal(store.snapshot().tree.roots.length,2)
})

test('auto folders behave like normal folders and deletion rebuilds on the next connection', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-placement-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 const p2=(cluster,namespace)=>({cluster:{key:cluster,name:cluster},namespace:{key:namespace,name:namespace}})
 const placement=p2('cl-1','ns-1')
 store.reconcile([{id:'finos-1',placement}])
 let snap=store.snapshot()
 const namespaceFolder=snap.tree.roots[0].children[0]
 // 普通目录能力：建子目录、把连接移走、删除目录都允许。
 snap=store.mutate('createFolder',{expectedRevision:snap.tree.revision,parentId:namespaceFolder.id,name:'子目录'})
 snap=store.mutate('move',{expectedRevision:snap.tree.revision,nodes:[c('finos-1')],parentId:null,before:null})
 snap=store.mutate('deleteFolder',{expectedRevision:snap.tree.revision,id:namespaceFolder.id,withChildren:true})
 // 删除后下一条同目标连接重新建两层目录；已在根目录的旧连接不搬家。
 store.reconcile([{id:'finos-1',placement},{id:'finos-2',placement}])
 snap=store.snapshot()
 const rebuilt=snap.tree.roots[0].children[0]
 assert.deepEqual(rebuilt.group.path,['cl-1','ns-1'])
 assert.deepEqual(connectionOrder(rebuilt.children),['finos-2'])
 assert.equal(connectionOrder(snap.tree.roots).includes('finos-1'),true)
})

test('nearestGroupPath finds the closest marker above manual folders and connections', () => {
 const cluster=f('cl'), namespace=f('ns'), manual=f('manual',[c('s')])
 cluster.group={path:['cl']}; namespace.group={path:['cl','ns']}; cluster.children=[namespace]; namespace.children=[manual]
 const index=indexTree(tree([cluster, f('plain',[c('t')])]))
 assert.deepEqual(nearestGroupPath(index,'folder:cl'),['cl'])
 assert.deepEqual(nearestGroupPath(index,'folder:ns'),['cl','ns'])
 assert.deepEqual(nearestGroupPath(index,'folder:manual'),['cl','ns'])
 assert.deepEqual(nearestGroupPath(index,'connection:s'),['cl','ns'])
 assert.equal(nearestGroupPath(index,'connection:t'),undefined)
})

test('deep cluster folder skips only that placement and keeps other records writable', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-placement-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const path=join(dir,'tree.json')
 // 用户把集群目录拖到第四层：其下已经放不下新的命名空间目录。
 writeFileSync(path, JSON.stringify({version:1,revision:0,roots:[
  {kind:'folder',id:'a',name:'A',children:[{kind:'folder',id:'b',name:'B',children:[{kind:'folder',id:'c',name:'C',children:[
   {kind:'folder',id:'cl',name:'cl-1',group:{path:['cl-1']},children:[]},
  ]}]}]},
 ]}))
 const store=new ConnectionTreeStore(path)
 const p2=(cluster,namespace)=>({cluster:{key:cluster,name:cluster},namespace:{key:namespace,name:namespace}})
 const entries=[{id:'blocked',placement:p2('cl-1','ns-1')},{id:'placed',placement:p2('cl-2','ns-2')}]
 assert.equal(store.reconcile(entries),1,'只有层级已满的连接被跳过')
 const tree=store.snapshot().tree
 assert.equal(indexTree(tree).get('connection:blocked')?.parentId,null,'未能归类的连接留在根目录')
 const cluster2=tree.roots.find(node=>node.kind==='folder'&&node.group?.path[0]==='cl-2')
 assert.deepEqual(cluster2.children[0].children[0],{kind:'connection',serviceId:'placed'})
 // 重复保存不再因同一目录抛错，也不会搬动已存在节点。
 assert.doesNotThrow(()=>store.reconcile(entries))
 assert.equal(store.snapshot().writable,true)
 assert.equal(indexTree(store.snapshot().tree).get('connection:blocked')?.parentId,null)
})

test('same 80-codepoint sibling names get a unique suffix without exceeding the limit', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-long-name-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 const long='命名'.repeat(40)
 const placement=namespace=>({cluster:{key:'cl-1',name:'集群'},namespace:{key:namespace,name:long}})
 // 同一集群下两个不同命名空间都取到相同的 80 码点展示名。
 store.reconcile([{id:'c1',placement:placement('ns-1')},{id:'c2',placement:placement('ns-2')}])
 const folders=store.snapshot().tree.roots[0].children
 assert.equal(folders.length,2)
 assert.notEqual(folders[0].name,folders[1].name)
 assert.deepEqual(folders.map(node=>[...node.name].length),[80,80])
 assert.ok(folders[1].name.endsWith(' (2)'))
 assert.deepEqual(connectionOrder(folders.flatMap(node=>node.children)).sort(),['c1','c2'])
})

test('folder create and rename reject missing or non-string names without writing', t => {
 const dir=mkdtempSync(join(tmpdir(),'tree-names-')); t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const store=new ConnectionTreeStore(join(dir,'tree.json'))
 store.reconcile([])
 const before=store.snapshot().tree
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:0,parentId:null}),/TREE_INVALID_NAME/)
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:0,parentId:null,name:42}),/TREE_INVALID_NAME/)
 assert.throws(()=>store.mutate('createFolder',{expectedRevision:0,parentId:null,name:null}),/TREE_INVALID_NAME/)
 assert.deepEqual(store.snapshot().tree,before,'非法名称不得写入磁盘或内存')
 const created=store.mutate('createFolder',{expectedRevision:0,parentId:null,name:'项目'})
 const id=created.tree.roots[0].id
 assert.throws(()=>store.mutate('renameFolder',{expectedRevision:created.tree.revision,id}),/TREE_INVALID_NAME/)
 assert.throws(()=>store.mutate('renameFolder',{expectedRevision:created.tree.revision,id,name:{}}),/TREE_INVALID_NAME/)
 assert.equal(store.snapshot().tree.roots[0].name,'项目')
 assert.equal(store.snapshot().tree.revision,created.tree.revision)
})


