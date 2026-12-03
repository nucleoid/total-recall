import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const root=process.env.EMBEDDING_RUNTIME_DIR;
if (!root) throw Error('Set EMBEDDING_RUNTIME_DIR to the patched standalone runtime bundle');
const {PersistentCpuGuard}=await import(pathToFileURL(`${root}/persistent-cpu-gateway.js`));
const now=Date.parse('2026-12-03T13:00:00Z'), GiB=1024**3;
const good={timestamp:now,hostId:'test',availableBytes:30*GiB,diskFreeBytes:1000*GiB,swapUsedBytes:9*GiB,memorySwapCurrent:0,memoryPsiAvg10:0,cgroupMemoryPsiAvg10:0,cpuPsiAvg10:1,load1:1,cpuQuota:200000,cpuPeriod:100000,memoryMax:8*GiB,memorySwapMax:0,dockerSocketPresent:false,beacon:{is_syncing:false,is_optimistic:false,el_offline:false,sync_distance:'0'}};
async function run(delta,closeFails=false){let fatal=[],transient=[],exits=[];const guard=new PersistentCpuGuard({mode:'cpu',authorizedUntil:'2027-10-30T10:03:00.000Z',hostId:'test'},async()=>{if(closeFails)throw Error('close');},{now:()=>now,sample:async()=>({...good,...delta}),writeFatal:async x=>fatal.push(x),writeTransient:async x=>transient.push(x),onFatal:x=>exits.push(x),clearInterval(){}});await assert.rejects(()=>guard.check());return {fatal,transient,exits};}
for(const beacon of [{...good.beacon,is_syncing:true,sync_distance:'22'},{...good.beacon,is_optimistic:true},{...good.beacon,el_offline:true},{...good.beacon,sync_distance:'3'}])test(`valid adverse beacon retries ${JSON.stringify(beacon)}`,async()=>{const r=await run({beacon});assert.deepEqual(r.exits,[75]);assert.equal(r.fatal.length,0);assert.equal(r.transient.length,1);});
test('combined CPU pressure and beacon lag retries',async()=>assert.deepEqual((await run({cpuPsiAvg10:31,beacon:{...good.beacon,is_syncing:true}})).exits,[75]));
for(const delta of [{memorySwapCurrent:1},{memorySwapMax:1},{availableBytes:GiB},{memoryMax:4*GiB},{cpuQuota:400000},{hostId:'other'},{timestamp:now-6000},{cpuPsiAvg10:NaN},{swapUsedBytes:15*GiB},{dockerSocketPresent:true},{cgroupMemoryPsiAvg10:5}])test(`hard guard remains fatal ${JSON.stringify(delta)}`,async()=>{const r=await run({...delta,beacon:{...good.beacon,is_syncing:true}});assert.deepEqual(r.exits,[1]);assert.equal(r.transient.length,0);});
for(const beacon of [{...good.beacon,is_syncing:'true'},{...good.beacon,sync_distance:'garbage'},{...good.beacon,sync_distance:-1},{}])test('malformed beacon stays fatal',async()=>assert.deepEqual((await run({cpuPsiAvg10:31,beacon})).exits,[1]));
test('failure to close backend stays fatal',async()=>assert.deepEqual((await run({beacon:{...good.beacon,is_syncing:true}},true)).exits,[1]));
test('expired authority is never recoverable',()=>{const g=new PersistentCpuGuard({mode:'cpu',authorizedUntil:'2027-10-30T10:03:00.000Z',hostId:'test'},async()=>{},{now:()=>Date.parse('2028-01-01')});assert.equal(g.recoverable({...good,beacon:{...good.beacon,is_syncing:true}},{}),false);});
