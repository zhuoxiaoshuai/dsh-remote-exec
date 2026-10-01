import test from 'node:test'
import assert from 'node:assert/strict'
import { compileCommandPolicy, decideAgentCommand } from '../src/command-policy.ts'
import { RemoteExecService } from '../src/service.ts'
import { createToolHandlers } from '../src/tools.ts'

const policy = compileCommandPolicy({policy:'blacklist', readOnlyPatterns:['.*']})
test('blacklist allows unmatched commands, data literals and common query chains', () => {
  for (const command of ['custom-program --anything', 'rg error /var/log', 'df -Th', 'systemctl status nginx --no-pager', 'systemctl restart nginx', 'systemctl stop nginx', 'systemctl disable nginx', 'service nginx restart', 'service nginx stop', 'shutdown -h now', 'cd /var/log && ls -la', 'cat app.log | sort | uniq -c', 'grep "kill" app.log', 'ls /tmp/install', "grep 'rm -rf /' app.log", "grep '$(kill 1); a > b' app.log", 'grep a\\|b app.log', 'docker logs stop', 'docker container logs stop', 'docker run nginx', 'docker stop cid', 'docker restart cid', 'docker kill cid', 'docker kill a b', 'docker compose down', "grep 'echo > /dev/sda' log", 'git status --short', 'git commit -m msg', 'git push origin main', 'git push --force', 'git -C /tmp reset --hard', 'cat app.log 2>&1 | head -20', 'journalctl --since "1 hour ago"', 'touch a', 'mkdir out', 'cp a b', 'mv a b', 'npm install', 'curl https://example.test', 'python script.py', 'python -c "print(1)"', 'node app.js', 'node -e "1"', 'bash -c "ls"', 'bash -c "rm /tmp/a"', 'kubectl apply -f app.yaml', 'sort -o out input', 'sed -i s/a/b/ file', 'rm /tmp/a', '/bin/rm /tmp/a', 'r"m" /tmp/a', 'rm -f /tmp/a', 'rmdir /tmp/a', 'docker rm cid', 'docker rmi img', 'kubectl -n prod delete pod abc', 'kubectl delete pod/abc', 'chmod 755 file', 'chmod -R 755 /tmp/a', 'chown user file', 'chown -R user /tmp/a', 'kill 1234', 'kill -9 1234', 'kill -9 -1', 'killall nginx', 'killall', 'pkill nginx', 'echo $PATH', 'echo ${PATH}', 'printenv PATH', 'env', 'cat .env', 'cat /etc/shadow', 'cat ~/.ssh/id_rsa', 'sudo systemctl stop nginx', 'FOO=bar ls', 'timeout 5 ls', 'nice ls', 'env FOO=bar ls', 'ls > out', 'cat $(pwd)', 'cat "`pwd`"', 'pwd\nls', 'ls &', 'ls &&', 'ls "open', 'cat <(ls)', 'cat <<EOF', 'ls ||| pwd', 'echo hi > /dev/sda', 'mkfs.ext4 /dev/sda', 'dd if=/dev/zero of=/dev/sda', 'git clean -n', 'git rm file']) assert.equal(decideAgentCommand(command,policy),'run',command)
})
test('blacklist asks only for broad deletion', () => {
  for (const command of ['rm -rf /tmp/a', 'rm -r /tmp/a', 'rm --recursive /tmp/a', 'rm a b', 'rm *', 'rmdir a b', 'docker rm a b', 'docker system prune', 'docker compose rm', 'kubectl delete pods --all', 'kubectl delete pod a b', 'bash -c "rm -rf /tmp/a"', 'find /tmp -delete', 'FOO=bar rm -rf /tmp/a', 'sudo rm -rf /tmp/a', 'timeout 5 rm -rf /tmp/a', 'git clean -fd', 'git rm -r dir', 'ip addr del 192.0.2.1/24 dev eth0', 'journalctl --vacuum-time=1s', 'dmesg --clear']) assert.equal(decideAgentCommand(command,policy),'approve',command)
})
test('hard denies and custom rules take precedence over unlisted command execution', () => {
  for (const command of ['rm -rf /', '/bin/rm -rf /', 'ls && rm -rf /', 'bash -c "rm -rf /"', 'sudo rm -rf /', 'timeout 5 rm -rf /']) assert.equal(decideAgentCommand(command,policy),'deny',command)
  const custom = compileCommandPolicy({policy:'blacklist',readOnlyPatterns:['.*'], dangerousPatterns:['custom-write'],denyPatterns:['forbidden']})
  assert.equal(decideAgentCommand('custom-write',custom),'approve')
  assert.equal(decideAgentCommand('forbidden',custom),'deny')
})
test('all AI command entrypoints ignore AI risk only in blacklist mode; raw input asks only for deletion', async () => {
  const requests = []
  const ctx = {emit(){},get(){return {async request(req){requests.push(req);return 'rejected'}}}}
  const service = new RemoteExecService(ctx)
  service.ensureState({id:'one',endpoint:'unused'})
  service.exec = async () => ({output:'done',exitCode:0})
  service.startInteractive = async () => ({output:'started'})
  const tools = createToolHandlers(ctx,service,policy), exec = {agent:{}}
  try {
    await tools.remote_exec({serviceId:'one',command:'custom-query',risk:'high',purpose:'test'},exec)
    await tools.remote_terminal({serviceId:'one',action:'start',command:'custom-query',risk:'high',purpose:'test'},exec)
    await tools.remote_exec_many({serviceIds:['one'],command:'custom-query',risk:'high',purpose:'test'},exec)
    assert.equal(requests.length,0)
    await assert.rejects(tools.remote_terminal({serviceId:'one',action:'input',text:'pwd',enter:true},exec),/no adapter/)
    assert.equal(requests.length,0)
    await assert.rejects(tools.remote_terminal({serviceId:'one',action:'input',text:'rm -rf /tmp/marker',enter:true},exec),/not approved/)
    await assert.rejects(tools.remote_exec({serviceId:'one',command:'rm -rf /tmp/marker',risk:'read-only',purpose:'test'},exec),/not approved/)
    await tools.remote_exec_many({commands:[{serviceId:'one',command:'custom-query',purpose:'test'},{serviceId:'one',command:'rm -rf /tmp/marker',purpose:'test'}]},exec)
    assert.equal(requests.length,3)
    assert.match(requests[2].reason,/rm -rf \/tmp\/marker/)
    assert.doesNotMatch(requests[2].reason,/custom-query/)
  } finally {await service.dispose()}
})

 test('manual batch applies blacklist on the server', async () => {
  const {TerminalBatch} = await import('../src/terminal-batch.ts')
  const calls = []
  const service = {executionGeneration:()=>0,checkLease(){},statusOf:()=> 'online',controlOf:()=>({mode:'idle'}),acquire:()=>({}),readTerminal(){},historyOf(){},release(){},async exec(id,command){calls.push(command);return {exitCode:0}}}
  const batch = new TerminalBatch(service,policy,()=>{})
  assert.throws(()=>batch.start(['one'],'rm -rf /tmp/marker',false,'danger'), error => error.confirmationRequired === true)
  const result = batch.start(['one'],'custom-query',false,'safe')
  for(let i=0; result.running && i<100; i++) await new Promise(resolve=>setTimeout(resolve,5))
  assert.equal(result.running,false)
  assert.deepEqual(calls,['custom-query'])
})
