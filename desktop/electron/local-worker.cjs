// Bounded JSON over pipes. No user text, account secrets or paths in command arguments.
const { spawn } = require('node:child_process');
const path = require('node:path');
const win = require('../../lib/windows.cjs');

function localWorker(data, script, request, {timeout=60000,signal,limit=1024*1024,engine=false}={}) {
  return new Promise((resolve,reject)=>{
    const input=JSON.stringify(request);
    if(Buffer.byteLength(input)>1800000)return reject(Error('Request is too large.'));
    if(signal?.aborted)return reject(Error('Cancelled.'));
    const windows=process.platform==='win32';
    if(engine&&!windows)return reject(Error('This review needs Robin for Windows.'));
    const python=engine?win.enginePython(data):windows?win.voicePython(data):path.join(data,'voice-313/bin/python');
    const env={ROBIN_DATA:data, PYTHONUTF8:'1', TOKENIZERS_PARALLELISM:'false'};
    for(const [name,value] of Object.entries(process.env)){
      if(/^(?:PATH|SystemRoot|WINDIR|LOCALAPPDATA|APPDATA|USERPROFILE|TEMP|TMP|HOME|LANG|SSL_CERT_FILE|SystemDrive|COMSPEC)$/i.test(name))
        env[name]=value;
    }
    if(engine)env.HERMES_HOME=process.env.ROBIN_AGENT_HOME||path.join(data,'agent');
    const child=spawn(python,[...win.isolated,path.join(__dirname,script)],{
      windowsHide:true,env,stdio:['pipe','pipe','ignore']
    });
    let output='',failure='';
    const stop=why=>{
      if(failure)return;
      failure=why;
      if(windows)win.stopTree(child);else child.kill();
    };
    const cancel=()=>stop('Cancelled.');
    const timer=setTimeout(()=>stop('The local operation timed out.'),timeout);
    signal?.addEventListener('abort',cancel,{once:true});
    child.on('error',()=>{failure='Local tools are unavailable. Run Repair in settings.';});
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      if(failure)return;
      output+=chunk;
      if(output.length>limit)stop('The response was too large.');
    });
    child.on('close',code=>{
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      if(signal?.aborted||failure||code!==0)return reject(Error(failure||'The local tool stopped. Check the installation.'));
      let result;
      try{ result=JSON.parse(output); }catch{return reject(Error('Invalid local tool response.'));}
      if(result?.error)return reject(Error(String(result.error).slice(0,300)));
      resolve(result);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input+'\n');
  });
}
module.exports={localWorker};
