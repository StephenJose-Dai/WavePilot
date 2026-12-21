"""Re-open real exported workbooks using independent parsers."""
from ui import client,wait_ui,sync_playwright,os,issues
import xlrd,openpyxl,base64,io,csv
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'),args=['--no-sandbox'])
    p=client(b)
    value='中文, "电台"\n下一行'
    p.evaluate("""s=>{
      for(let i=0;i<2500;i++)logs.server.push({time:'2026',level:'INFO',message:'消息'+i});
      for(const message of [s,'00001234567890123456789','=1+1'])logs.plugin.push({time:'2026',level:'WARN',message});
    }""",value)
    long='地'*3799+'📻'+'台站'*16000
    p.evaluate("v=>logs.system.push({time:'2026',level:'INFO',message:v})", long)
    for group,formats in [('qso',['csv','xls','xlsx']),('log',['csv','xls','xlsx','txt'])]:
        p.evaluate("navigate('"+('qso' if group=='qso' else 'logs')+"')")
        for fmt in formats:
            p.select_option('#'+group+'ExportFormat',fmt)
            p.click('#export'+('Qso' if group=='qso' else 'Logs'))
            wait_ui(p,"!exportReport.busy")
            receipt=p.locator('#'+group+'ExportResult').text_content()
            assert '已保存' in receipt and receipt.endswith('.'+fmt), receipt
            data=base64.b64decode(p.evaluate('btoa(reportData)'))
            if fmt=='xls':
                sh=xlrd.open_workbook(file_contents=data).sheet_by_index(0)
                rows=[sh.row_values(i) for i in range(sh.nrows)]
            elif fmt=='xlsx':rows=list(openpyxl.load_workbook(io.BytesIO(data),read_only=True).active.values)
            elif fmt=='csv':rows=list(csv.reader(io.StringIO(data.decode('utf-8-sig'))))
            else:
                assert value in data.decode()
                continue
            values=[str(v) for row in rows for v in row]
            if group=='log':
                assert any(''.join(str(x or '') for x in r[3:])==long for r in rows)
                assert value in values and '00001234567890123456789' in values and ("'=1+1" if fmt=='csv' else '=1+1') in values
            else:assert '4613253' in values and '123456702' in values
            print('PASS',group,fmt,len(rows),len(data))
    for flag,expect in [('reportCancel','已取消'),('reportFail','导出失败')]:
        p.evaluate('window.'+flag+'=true')
        p.click('#exportLogs')
        wait_ui(p,'!exportReport.busy')
        assert expect in p.locator('#logExportResult').text_content()
        p.evaluate('window.'+flag+'=false')
    shared=p.evaluate('''async()=>{
      window.WaveFolders={postMessage(text){
        const {id,cmd,path}=JSON.parse(text);
        if(cmd!=='report')throw Error('unexpected folder picker');
        WaveFolders.onmessage({data:JSON.stringify({id,ok:true,value:'Documents/WavePilot/Exports/'+path})});
      }};
      return await saveReport('WavePilot-system-logs.txt',new Uint8Array([1,2,3]));
    }''')
    assert shared=='已保存 · Documents/WavePilot/Exports/WavePilot-system-logs.txt',shared
    print('PASS Android publishes the report in the authorized folder under Exports')
    assert not issues,issues
    b.close()
    print('PASS TXT, cancel and IO error')
