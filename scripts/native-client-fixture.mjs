/** Minimal native slot host for component tests; real Harness has a separate acceptance. */
export const nativeClientHtml = `<!doctype html><meta charset="utf-8">
<style>body{margin:0;background:#090d13;color:#91a2ba;font:13px system-ui}#panel{position:relative;height:100vh;width:504px;max-width:100vw;margin-left:auto}#entry{position:fixed;left:4px;top:4px}</style>
<div id="root"></div><script src="/react.js"></script><script src="/react-dom.js"></script><script>
let sessionSnapshot={current:'fixture',byId:{fixture:{}}};const sessionListeners=new Set();window.selectTestSession=id=>{sessionSnapshot={current:id,byId:{...sessionSnapshot.byId,[id]:{}}};for(const fn of sessionListeners)fn()};
const entries=new Map(),cleanups=[];let optional,stopOptional;const root=ReactDOM.createRoot(document.getElementById('root'));
const render=()=>root.render(React.createElement(React.Fragment,{},
 React.createElement('div',{id:'entry'},React.createElement('input',{'aria-label':'测试聊天输入',placeholder:'聊天区'}),entries.get('conversation.input.left')?.({})),
 React.createElement('div',{id:'panel'},entries.get('shell.overlay')?.({}))));
window.__ModuleLoader__={load({factory}){factory(name=>{if(name==='react')return React;if(name==='react-dom')return ReactDOM;throw Error(name)}).apply({
 sessions:{list:{getSnapshot:()=>sessionSnapshot,subscribe(fn){sessionListeners.add(fn);return()=>sessionListeners.delete(fn)}}},
 effect(fn){cleanups.push(fn())},inject(names,fn){optional=fn;return{dispose(){stopOptional?.();stopOptional=undefined;optional=undefined}}},slots:{inject(name,fn){return fn()},register(options,component){
 if(entries.has(options.name))throw Error('duplicate native seat');entries.set(options.name,component);render();return()=>{entries.delete(options.name);render()}
 }}})}};
window.disposePlugin=()=>{for(const dispose of cleanups.reverse())dispose()};
window.setTestSidebar=service=>{stopOptional?.();stopOptional=service?optional({betterSidebar:service}):undefined};
</script><script src="/client.js"></script>`
