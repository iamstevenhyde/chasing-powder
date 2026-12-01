# usage: python shoot.py <loopdir>  -> shots/<loopdir>/{gl,three}_{state}.png at desktop and phone sizes
import sys, json, subprocess, time
from playwright.sync_api import sync_playwright
out = sys.argv[1]; import os; os.makedirs('shots/'+out, exist_ok=True)
srv = subprocess.Popen([sys.executable,'-m','http.server','8765'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
STATES = [('bare','normal'),('s1','normal'),('s3','drought'),('maxed','normal'),('maxed','powder')]
log = {}
try:
  with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-angle=d3d11','--ignore-gpu-blocklist','--enable-gpu'])
    for vw,(W,H) in [('desk',(1280,800)),('phone',(390,844))]:
      for r in ['gl','three']:
        pg = b.new_page(viewport={'width':W,'height':H}, device_scale_factor=2 if vw=='phone' else 1)
        errs=[]; pg.on('console', lambda m, e=errs: e.append(m.text) if m.type in ('error','warning') else None)
        for st,wx in STATES:
          url=f'http://localhost:8765/team.html?mtnDemo={st}&mtnWeather={wx}&mtnYaw=0.3&mtnStill=1&mtnPreview=1&renderer={r}'
          pg.goto(url); pg.wait_for_timeout(4000)
          name=f'{r}_{vw}_{st}_{wx}'
          pg.screenshot(path=f'shots/{out}/{name}.png', timeout=90000); print(name, flush=True)
          try: log[name]=pg.evaluate('window.__selfTest()')
          except Exception as ex: log[name]=str(ex)
        log[f'{r}_{vw}_errors']=errs[:8]
        if vw=='desk':  # frame rate: spinning (no mtnStill), rAF deltas over 4 s
          pg.goto(f'http://localhost:8765/team.html?mtnDemo=maxed&mtnWeather=normal&mtnPreview=1&renderer={r}'); pg.wait_for_timeout(4000)
          log[f'{r}_fps']=pg.evaluate('new Promise(res=>{const d=[];let l=performance.now();function f(t){d.push(t-l);l=t;if(d.length<240)requestAnimationFrame(f);else{d.sort((a,b)=>a-b);res({median_ms:+d[120].toFixed(2),p95_ms:+d[228].toFixed(2),fps:Math.round(1000/d[120])})}}requestAnimationFrame(f)})')
        pg.close()
    b.close()
finally:
  srv.terminate()
json.dump(log, open(f'shots/{out}/selftest.json','w'), indent=1)
print(json.dumps({k:(v if 'errors' in k else (v.get('drawCalls') if isinstance(v,dict) else v)) for k,v in log.items()}, indent=0)[:3000])
