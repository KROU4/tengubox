#!/bin/sh
# Run only in an ephemeral, offline container. Never touch the runner's hosts.
set -eu
test -f /.dockerenv
test "$TENGUBOX_ISOLATED" = "1"
before=$(sha256sum /etc/hosts)
node dist/tengubox.cjs hosts add
node dist/tengubox.cjs hosts add
node <<'NODE'
const {domains,allowed}=require('./packages/netguard/policy.cjs');
const {lookup}=require('node:dns').promises;
const fs=require('node:fs');
const assert=require('node:assert/strict');
(async()=>{
 for(const host of domains){
  const addresses=await lookup(host,{all:true});
  assert.ok(addresses.length && addresses.every(x=>['0.0.0.0','::'].includes(x.address)),host);
  console.log(host,'blocked');
 }
 const hosts=fs.readFileSync('/etc/hosts','utf8');
 for(const host of allowed)assert.ok(!hosts.includes(' '+host+'\n'));
})().catch(err=>{console.error(err);process.exitCode=1});
NODE
node dist/tengubox.cjs hosts remove
node dist/tengubox.cjs hosts remove
test "$before" = "$(sha256sum /etc/hosts)"
echo 'hosts restored byte for byte'
