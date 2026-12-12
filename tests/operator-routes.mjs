import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../server/worker.mjs";
import { clearOperatorJwksCacheForTests } from "../server/operator-auth.mjs";

const raw = new DatabaseSync(":memory:");
for (const migration of ["0001_hero_trust.sql","0002_tenant_api_keys.sql","0003_tenants.sql","0004_operator_audit.sql","0005_operator_event_markers.sql", "0007_operator_audit_resource.sql"]) {
  raw.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
}
const db = {
  prepare(sql) {
    let args=[];
    const statement={sql,args:[],bind(...values){args=values;this.args=values;return this;},
      async run(){const r=raw.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}};},
      async first(){return raw.prepare(sql).get(...args)??null;},
      async all(){return {results:raw.prepare(sql).all(...args)}}};
    return statement;
  },
  async batch(statements) {
    raw.exec("SAVEPOINT operator_route_batch");
    try {
      const results=statements.map(s=>({meta:{changes:Number(raw.prepare(s.sql).run(...s.args).changes)}}));
      raw.exec("RELEASE operator_route_batch");
      return results;
    } catch(error) { raw.exec("ROLLBACK TO operator_route_batch");raw.exec("RELEASE operator_route_batch");throw error; }
  }
};

const team="team.cloudflareaccess.com", issuer="https://"+team, audience="hero-trust-test-aud";
const pair=await webcrypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const jwk=await webcrypto.subtle.exportKey("jwk",pair.publicKey);
Object.assign(jwk,{kid:"operator-key-1",alg:"RS256",use:"sig"});
const originalFetch=globalThis.fetch;
globalThis.fetch=async url=>new URL(url).pathname==="/cdn-cgi/access/certs"
  ? new Response(JSON.stringify({keys:[jwk]}),{status:200,headers:{"content-type":"application/json"}})
  : new Response("",{status:404});
clearOperatorJwksCacheForTests();

const encoder=new TextEncoder();
const b64=value=>Buffer.from(value).toString("base64url");
async function token(subject) {
  const header=b64(JSON.stringify({alg:"RS256",typ:"JWT",kid:"operator-key-1"}));
  const payload=b64(JSON.stringify({iss:issuer,aud:audience,sub:subject,exp:Math.floor(Date.now()/1000)+300,nbf:Math.floor(Date.now()/1000)-1}));
  const input=header+"."+payload;
  const signature=await webcrypto.subtle.sign({name:"RSASSA-PKCS1-v1_5"},pair.privateKey,encoder.encode(input));
  return input+"."+b64(new Uint8Array(signature));
}
const env={DB:db,ACCESS_TEAM_DOMAIN:team,ACCESS_AUD:audience,
  OPERATOR_SUBJECTS:"operator-admin,operator-reader,operator-issuer",
  OPERATOR_PERMISSIONS:JSON.stringify({
    "operator-admin":["tenant:read","tenant:manage","tenant:key:issue","tenant:key:revoke","audit:read"],
    "operator-reader":["tenant:read"],
    "operator-issuer":["tenant:key:issue"]
  })};
const adminToken=await token("operator-admin"), readerToken=await token("operator-reader"), issuerToken=await token("operator-issuer");
const request=(path,{method="GET",access=adminToken,body}={})=>new Request("https://api.herotrust.test"+path,{
  method,headers:{...(access?{"cf-access-jwt-assertion":access}:{}),...(body!==undefined?{"content-type":"application/json"}:{})},
  ...(body!==undefined?{body:JSON.stringify(body)}:{})
});

try {
  let response=await worker.fetch(request("/operator/v1/tenants",{access:null}),env);
  assert.equal(response.status,401);
  response=await worker.fetch(request("/operator/v1/tenants?limit=101"),env);
  assert.equal(response.status,400);

  response=await worker.fetch(request("/operator/v1/tenants",{method:"POST",body:{tenant_id:"tenant-route",name:"Route Partner"}}),env);
  assert.equal(response.status,201);
  response=await worker.fetch(request("/operator/v1/tenants"),env);
  assert.equal(response.status,200);
  const tenantPage=await response.json();
  assert.equal(tenantPage.tenants.length,1);
  assert.equal(tenantPage.next_cursor,null);
  response=await worker.fetch(request("/operator/v1/tenants?cursor=bad-cursor"),env);
  assert.equal(response.status,400);

  response=await worker.fetch(request("/operator/v1/tenants",{method:"POST",access:readerToken,body:{tenant_id:"denied-tenant",name:"Denied"}}),env);
  assert.equal(response.status,403);

  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys",{method:"POST",body:{key_id:"route-key",scopes:["verification:read"]}}),env);
  assert.equal(response.status,201);
  const key=(await response.json()).key;
  assert.match(key.token,/^ht_live_/);
  response=await worker.fetch(request("/operator/v1/audit",{access:key.token}),env);
  assert.equal(response.status,401);
  const accessAsTenant=new Request("https://api.herotrust.test/v1/verifications/not-real",{
    headers:{authorization:"Bearer "+adminToken,"x-hero-trust-subject":"driver:1"}
  });
  response=await worker.fetch(accessAsTenant,env);
  assert.equal(response.status,401);
  const stored=raw.prepare("SELECT key_hash FROM hero_trust_tenant_api_keys WHERE key_id='route-key'").get();
  assert.equal(stored.key_hash===key.token,false);
  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys",{access:readerToken}),env);
  assert.equal(response.status,200);
  const keyPage=await response.json();
  const listedKeys=keyPage.keys;
  assert.equal(listedKeys.length,1);
  assert.equal(keyPage.next_cursor,null);
  assert.equal(listedKeys[0].keyId,"route-key");
  assert.equal("keyHash" in listedKeys[0],false);
  assert.equal("token" in listedKeys[0],false);

  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys/route-key/rotate",{
    method:"POST",access:issuerToken,body:{new_key_id:"should-not-issue",scopes:["verification:read"]}
  }),env);
  assert.equal(response.status,403);

  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys/route-key/rotate",{
    method:"POST",body:{new_key_id:"route-key-v2",scopes:["verification:read"]}
  }),env);
  assert.equal(response.status,201);
  const rotated=(await response.json()).key;
  assert.match(rotated.token,/^ht_live_/);
  assert.equal(raw.prepare("SELECT revoked_at FROM hero_trust_tenant_api_keys WHERE key_id='route-key'").get().revoked_at!==null,true);
  assert.equal(raw.prepare("SELECT key_hash FROM hero_trust_tenant_api_keys WHERE key_id='route-key-v2'").get().key_hash===rotated.token,false);
  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys"),env);
  assert.equal((await response.json()).keys.length,2);

  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys/route-key-v2",{method:"DELETE"}),env);
  assert.equal(response.status,200);
  assert.equal(raw.prepare("SELECT revoked_at FROM hero_trust_tenant_api_keys WHERE key_id='route-key'").get().revoked_at!==null,true);

  response=await worker.fetch(request("/operator/v1/tenants/tenant-route",{method:"PATCH",body:{status:"suspended"}}),env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).changed,true);

  response=await worker.fetch(request("/operator/v1/audit"),env);
  assert.equal(response.status,200);
  const auditPage=await response.json();
  const audit=auditPage.events;
  assert.equal(audit.length,6);
  assert.equal(auditPage.next_cursor,null);
  response=await worker.fetch(request("/operator/v1/audit?limit=2"),env);
  const firstAuditPage=await response.json();
  assert.equal(firstAuditPage.events.length,2);
  assert.ok(firstAuditPage.next_cursor);
  response=await worker.fetch(request("/operator/v1/audit?limit=2&cursor="+encodeURIComponent(firstAuditPage.next_cursor)),env);
  const secondAuditPage=await response.json();
  assert.equal(secondAuditPage.events.length,2);
  assert.equal(secondAuditPage.events.some(a=>firstAuditPage.events.some(b=>a.eventId===b.eventId)),false);
  assert.ok(audit.every(item=>item.actor==="operator-admin"));
  assert.equal("key_hash" in audit[0],false);
  assert.ok(audit.some(item=>item.resourceId==="route-key"));
  assert.ok(audit.some(item=>item.resourceId==="route-key-v2" && item.action==="tenant:key:rotate_issue"));

  response=await worker.fetch(request("/operator/v1/tenants",{method:"POST",body:{tenant_id:"bad id",name:"Invalid"}}),env);
  assert.equal(response.status,400);

  // A repeated state change and repeated revoke do not create false success audit rows.
  response=await worker.fetch(request("/operator/v1/tenants/tenant-route",{method:"PATCH",body:{status:"suspended"}}),env);
  assert.equal(response.status,200);
  assert.equal((await response.json()).changed,false);
  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys/route-key-v2",{method:"DELETE"}),env);
  assert.equal(response.status,404);
  response=await worker.fetch(request("/operator/v1/tenants/tenant-route/keys",{method:"POST",body:{key_id:"blocked-key",scopes:["verification:read"]}}),env);
  assert.equal(response.status,503);
  response=await worker.fetch(request("/operator/v1/audit?limit=101"),env);
  assert.equal(response.status,400);
  response=await worker.fetch(request("/operator/v1/audit"),env);
  assert.equal((await response.json()).events.length,6);

  console.log("HERO TRUST operator route tests passed");
} finally {
  globalThis.fetch=originalFetch;
  clearOperatorJwksCacheForTests();
  raw.close();
}
