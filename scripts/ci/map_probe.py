"""Probe selected production map APIs with a fixed public point. Never print URLs or exceptions."""
import base64
import json
import math
import os
from pathlib import Path
import shutil
from urllib.parse import urlencode
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
LON, LAT = 116.397, 39.908
SUMMARY = os.getenv('GITHUB_STEP_SUMMARY')


def report(name, status):
    ok = status == '通过'
    print(('' if ok else '::warning::') + name + ' · ' + status)
    if SUMMARY:
        with open(SUMMARY, 'a', encoding='utf8') as out:
            out.write(f'- {name}　{status}\n')


def raster(page, name, url, params, size):
    try:
        res = page.request.get(url + '?' + urlencode(params), timeout=9000, max_redirects=0)
        if not res.ok:
            return report(name, 'HTTP ' + str(res.status))
        body = res.body()
        if len(body) > 2097152:
            return report(name, '图像过大')
        if body.lstrip().startswith(b'{'):
            code = str(json.loads(body).get('infocode',''))
            return report(name, '接口拒绝请求' + (' ' + code if code.isascii() and code.isdigit() and len(code)==5 else ''))
        dims = page.evaluate("""async data=>{
          const bytes=Uint8Array.from(atob(data), c=>c.charCodeAt(0));
          const img=await createImageBitmap(new Blob([bytes]));
          return [img.width,img.height];
        }""", base64.b64encode(body).decode())
        report(name, '通过' if dims==size else '图片尺寸不匹配')
    except Exception:
        report(name, '网络或图片解码失败')


def sdk(browser, cfg, satellite, retry=False):
    compat = satellite and not retry
    name = '高德 JS ' + (('卫星底图 1.4.15' if compat else '备用卫星图 2.0') if satellite else '标准图')
    page = browser.new_page()
    status='error'
    try:
        statuses=set()
        page.on('response',lambda r: statuses.add(r.status) if r.status>=400 and r.request.resource_type in ['image','xhr','fetch'] else None)
        page.route('http://tauri.localhost/check', lambda r: r.fulfill(
            content_type='text/html', body='<iframe width="512" height="384" sandbox="allow-scripts allow-same-origin" src="http://wpmap.localhost/map"></iframe>'))
        page.route('http://wpmap.localhost/map', lambda r: r.fulfill(
            content_type='text/html', body=(ROOT/'src-tauri/src/amap.html').read_text(encoding='utf8')))
        page.goto('http://tauri.localhost/check', timeout=5000)
        status = page.evaluate("""payload=>new Promise(resolve=>{
          const ch=new MessageChannel();
          ch.port1.onmessage=({data})=>{
            if(data.type==='complete')resolve('complete');
            if(data.type==='failed')resolve(data.reason);
          };
          setTimeout(()=>resolve('timeout'),12000);
          frames[0].postMessage(payload,'http://wpmap.localhost',[ch.port2]);
        })""", dict(type='wp-map', compat=compat, key=cfg['amapKey'], code=cfg.get('amapSecurityCode',''),
                    view=dict(center=[LON,LAT],zoom=11,fontScale=100,fit=True,satellite=satellite)))
        if status=='complete':
            page.wait_for_timeout(500)
            image=page.screenshot(clip=dict(x=52,y=50,width=402,height=270),timeout=3000)
            visible=page.evaluate("""async data=>{
              const bytes=Uint8Array.from(atob(data), c=>c.charCodeAt(0));
              const img=await createImageBitmap(new Blob([bytes]));
              const c=document.createElement('canvas').getContext('2d');
              c.drawImage(img,0,0,128,96);
              const rgba=c.getImageData(0,0,128,96).data;
              const colors=new Set();
              for(let i=0;i<rgba.length;i+=4)colors.add((rgba[i]<<16)|(rgba[i+1]<<8)|rgba[i+2]);
              return colors.size>12;
            }""",base64.b64encode(image).decode())
            if not visible:status='blank'
        if status!='complete' and statuses:
            report(name+' 图层请求','HTTP '+','.join(map(str,sorted(statuses))))
        report(name, {'complete':'通过','blank':'地图区域空白','timeout':'底图超时','origin':'来源受限','auth':'鉴权失败',
                      'platform':'Key 类型不符','code':'安全密钥不匹配','quota':'配额不足',
                      'script':'脚本加载失败'}.get(status,'渲染失败'))
    except Exception:
        report(name, '浏览器检查失败')
    finally:
        page.close()
    if satellite and not retry and status in ('timeout','blank','init','script','draw','policy'):
        sdk(browser,cfg,True,True)


def probe(browser,cfg):
    page = browser.new_page()
    if cfg['provider'] in ('both','amap'):
        js = cfg.get('amapJs') or cfg.get('amapSecurityCode')
        key = cfg.get('amapServiceKey') or ('' if js else cfg.get('amapKey'))
        if key:
            raster(page,'高德 Web 服务标准图','https://restapi.amap.com/v3/staticmap',
                   dict(location=f'{LON:.6f},{LAT:.6f}',zoom=11,size='512*384',key=key),[512,384])
        if js:
            sdk(browser,cfg,False)
            if cfg['satellite'] in ('both','amap'):
                sdk(browser,cfg,True)
        elif not key:
            report('高德','未配置 Key')
    if cfg['provider'] in ('both','tianditu'):
        layers = ['vec','cva']
        if cfg['satellite'] in ('both','tianditu'):
            layers += ['img','cia']
        x=int((LON+180)/360*2048)
        y=int((1-math.asinh(math.tan(math.radians(LAT)))/math.pi)*1024)
        for layer in layers:
            host=(x+3*y+(4 if layer.startswith('c') else 0))%8
            raster(page,'天地图 '+layer,f'https://t{host}.tianditu.gov.cn/{layer}_w/wmts',
                   dict(SERVICE='WMTS',REQUEST='GetTile',VERSION='1.0.0',LAYER=layer,STYLE='default',
                        TILEMATRIXSET='w',FORMAT='tiles',TILEMATRIX=11,TILEROW=y,TILECOL=x,tk=cfg['tdtKey']),[256,256])
    page.close()


if __name__=='__main__':
    try:
        raw=(ROOT/'ui/map-config.local.js').read_text(encoding='utf8').strip()
        cfg=json.loads(raw.removeprefix('window.WAVEPILOT_MAP_CONFIG = Object.freeze(').removesuffix(');'))
        with sync_playwright() as pw:
            chrome=os.getenv('CHROMIUM') or shutil.which('google-chrome') or shutil.which('chromium')
            browser=pw.chromium.launch(executable_path=chrome,headless=True)
            probe(browser,cfg)
            browser.close()
    except Exception:
        report('地图检查','无法完成，请检查运行环境')
        raise SystemExit(1) from None
