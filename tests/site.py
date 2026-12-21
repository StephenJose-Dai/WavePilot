"""Playwright regression for project Pages, using release fixtures instead of the user's account."""
import os,sys
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/ci'))
from release import version_info,expected
repo='StephenJose-Dai/WavePilot'
v=version_info('26.12.13.0105')
files,inventory=expected(v,True,True,True)
inventory.update([f+'.sha256' for f in inventory]);inventory.add('SHA256SUMS.txt')
pages=(ROOT/'docs/index.html').as_uri()
manual=(ROOT/'docs/manual.html').as_uri()
errors=[]
def ok(value,desc):
    assert value,desc
    print('PASS',desc,flush=True)
def response(mode):
    assets=inventory if mode!='missing' else {n for n in inventory if not n.endswith('.ipa')}
    return dict(tag_name=v['tag'],draft=False,prerelease=mode=='prerelease',assets=[
        dict(name=n,state='uploaded',size=1024*512,browser_download_url='https://untrusted.invalid/'+n) for n in assets])
def native_downloads(browser):
    name='WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+v['display']+'.hap'
    for language in ('','zh-TW','en'):
        url=(ROOT/'docs'/language/'index.html').as_uri()+'?device=HarmonyNext'
        for present in (False,True):
            if present: inventory.update([name,name+'.sha256'])
            p=launch(browser,390)
            p.goto(url)
            p.wait_for_selector('#extras')
            link=p.locator('#download')
            assert p.locator('#howto').get_attribute('href').endswith('#harmony')
            if present:
                assert link.get_attribute('href').endswith(name)
                assert p.locator('#checksum').get_attribute('href').endswith(name+'.sha256')
                inventory.difference_update([name,name+'.sha256'])
            else:
                assert link.get_attribute('href') is None
            p.evaluate("window.WavePilotInstallLinks={iPhone:'https://apps.apple.com/app/id123',iPad:'https://apps.apple.com.invalid/'}")
            p.click('[data-device="iPhone"]')
            assert link.get_attribute('href')=='https://apps.apple.com/app/id123'
            p.click('[data-device="iPad"]')
            assert 'invalid' not in link.get_attribute('href')
            p.close()
    ok(True,'3 languages · HAP with checksum, missing HAP, official and invalid links')

def launch(b,width,mode='live'):
    p=b.new_page(viewport=dict(width=width,height=870))
    p.set_default_timeout(4500)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.route('https://**/*',lambda r:r.abort())
    p.route('https://api.github.com/repos/'+repo+'/releases/latest',lambda route:
        route.fulfill(status={'404':404,'limit':403}.get(mode,200),json=response(mode),
                      headers={'Access-Control-Allow-Origin':'*'}))
    return p
def fit(p):
    return p.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
def downloads(b):
    p=launch(b,1390)
    p.goto(pages)
    p.wait_for_selector('#download[aria-disabled=false]')
    for key,name in files.items():
        platform,abi=key.split('-',1)
        device=dict(harmony='HarmonyOS',linux='Linux',portable='Portable',darwin='macOS',windows='Windows',android='Android',androidpad='AndroidPad',iphone='iPhone',ipad='iPad')[platform]
        p.click('[data-device="'+device+'"]')
        if platform=='harmony':p.select_option('#arch','pad' if abi=='pad' else 'universal')
        if platform in ('android','androidpad','windows','portable','linux'):
            if platform=='windows':abi={'i686':'x86','x86_64':'x64','aarch64':'arm64'}[abi]
            p.select_option('#arch',abi)
        ok(p.locator('#download').get_attribute('href')=='https://github.com/'+repo+'/releases/download/'+v['tag']+'/'+name,'package '+key)
        assert p.locator('#checksum').get_attribute('href').endswith(name+'.sha256')
    p.click('[data-device="HarmonyOS"]')
    assert p.locator('#download').get_attribute('href').endswith(files['harmony-phone'])
    assert '/archive/refs/tags/' in p.locator('#source').get_attribute('href')
    ok(p.locator('#source').get_attribute('href').endswith('.zip') and p.locator('#hashes').get_attribute('href').endswith('SHA256SUMS.txt'),'source and SHA-256')
    p.close()
    for mode in ['404','limit','prerelease','missing']:
        p=launch(b,360,mode)
        p.goto(pages+'?device=iPhone')
        p.wait_for_function("!document.querySelector('#state').innerText.includes('正在读取')")
        ok(fit(p) and not p.locator('#download').get_attribute('href') and 'github.com/' in p.locator('#release').get_attribute('href'),mode+' fallback without false links')
        p.close()
def book(b):
    for w in [320,393,768,1440]:
        p=launch(b,w)
        p.goto(pages)
        p.wait_for_selector('#download[aria-disabled=false]')
        for button in p.locator('[data-device]').all():
            button.click()
            assert fit(p)
        p.click('#howto')
        p.wait_for_selector('#android')
        ok(fit(p),'download layout and manual link '+str(w))
        for a in p.locator('#contents a').all():
            anchor=a.get_attribute('href')
            p.evaluate('hash=>location.hash=hash',anchor)
            p.wait_for_selector(anchor+':visible')
            assert fit(p),(anchor,w)
        ok(p.locator('article:visible').count()==1 and p.locator('article').count()==14,'all 14 chapters '+str(w))
        p.fill('#query','GWID')
        p.press('#query','Enter')
        p.wait_for_selector('#log:visible')
        ok(p.url.endswith('#log'),'search and jump '+str(w))
        p.fill('#query','no-match-123')
        ok(p.locator('#noresults').is_visible(),'empty search '+str(w))
        p.close()
    p=launch(b,1024)
    p.goto(pages)
    p.click('.actions a[href="manual.html#connect"]')
    p.wait_for_selector('#connect:visible')
    ok(p.url.endswith('manual.html#connect') and
       {file.name for file in (ROOT/'docs').glob('*.html')}=={'index.html','manual.html'},
       'home links to first connection guide and only two site pages exist')
    p.close()

def counters(b):
    url='https://busuanzi.ibruce.info/busuanzi/2.3/busuanzi.pure.mini.js'
    for folder,words in [('',('本站总访问量655351次','您是第655351位访问本站的 HAM')),
                         ('zh-TW',('本站總訪問量655351次','您是第655351位訪問本站的 HAM')),
                         ('en',('Total site visits 655351','You’re HAM visitor #655351'))]:
        for page in ['index.html','manual.html']:
            p=launch(b,320)
            calls=[]
            def stat(route):
                calls.append(route.request.url)
                route.fulfill(content_type='application/javascript',body=f"""
                    window.completeVisit=()=>document.getElementById('busuanzi_value_site_pv').textContent='{655350+len(calls)}';
                """)
            p.route(url,stat)
            p.goto((ROOT/'docs'/folder/page).as_uri())
            badge=p.locator('footer .site-visits')
            for step in range(3):
                if step:
                    p.reload()
                assert badge.is_hidden() and calls==[url]*(step+1)
                assert not p.locator('#busuanzi_value_site_uv').count()
                p.evaluate('completeVisit()')
                badge.wait_for(state='visible')
                assert all(word.replace('655351',str(655351+step)) in badge.inner_text() for word in words),badge.inner_text()
            assert badge.locator('strong').count()==2 and badge.evaluate("""el=>
                [...el.querySelectorAll('strong,strong span')].every(n=>
                 getComputedStyle(n).color==='rgb(0, 0, 0)'&&+getComputedStyle(n).fontWeight>=700)""")
            assert fit(p)
            p.close()
    ok(True,'download and manual · localized PV and HAM visit ordinal, two reloads, delayed response, bold black counts, mobile width')

with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
    try:
        counters(browser)
        native_downloads(browser)
        downloads(browser)
        book(browser)
        for w in [320,768,1440]:
            p=launch(browser,w)
            p.goto(pages+'?device=Linux')
            for lang in ['en','zh-TW','zh-CN']:
                p.select_option('.locale',lang)
                p.wait_for_selector('html[lang="'+lang+'"] #download[aria-disabled=false]')
                assert fit(p) and p.locator('[data-device=Linux]').get_attribute('aria-pressed')=='true',(lang,w)
            p.click('.actions a[href="manual.html#connect"]')
            for lang in ['en','zh-TW','zh-CN']:
                p.select_option('.locale',lang)
                p.wait_for_selector('html[lang="'+lang+'"] #connect:visible')
                for a in p.locator('#contents a').all():
                    anchor=a.get_attribute('href')
                    p.evaluate('hash=>location.hash=hash',anchor)
                    p.wait_for_selector(anchor+':visible')
                    assert fit(p),(lang,w,anchor)
                p.evaluate("location.hash='connect'")
                p.wait_for_selector('#connect:visible')
            ok(True,'three locales, release and chapter continuity '+str(w))
            p.close()
        ok(not errors,'no JavaScript errors '+str(errors))
    finally:browser.close()
