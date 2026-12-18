import { webview } from '@kit.ArkWeb';
import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { geoLocationManager } from '@kit.LocationKit';
import { connection, http } from '@kit.NetworkKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import radio from 'libwavepilot.so';
import { Mic } from '../Mic';
import { Vault, Row } from '../Vault';

class Config {
  host: string = '';
  port: number = 0;
  auth: string = '';
  callsign: string = '';
  dmrId: string = '';
  essid: string = '';
  iaxUser: string = '';
}
class Args {
  host: string = '';
  lat: number = 0;
  lon: number = 0;
  id: string = '';
  op: string = '';
  token: string = '';
  config: Config = new Config();
  password: string | null = null;
  kind: string = '';
  offset: number = 0;
  cutoff: number = 0;
  key: string = '';
  value: string | null = null;
  service: string = '';
  query: string = '';
  request: boolean = false;
  rows: Row[] = [];
}
class Message {
  seq: number = 0;
  cmd: string = '';
  args: Args = new Args();
}
class Result {
  value: Object | null = null;
  error: string = '';
}

function scope(c: Config): string {
  const identity: string[] = c.auth === 'iax' ? [c.iaxUser] : [c.callsign, c.dmrId, c.essid];
  return 'node:' + JSON.stringify([c.host.toLowerCase(), String(c.port), c.auth].concat(identity));
}

// Only a bundled document receives this port. No JS interface is injected into subframes.
@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private port?: webview.WebMessagePort;
  private ctx: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
  private db: Vault = new Vault();
  private mic: Mic = new Mic();
  private active: string = '';
  private pending: number = 0;
  @StorageLink('foreground') @Watch('foregroundChanged') foreground: boolean = true;

  foregroundChanged(): void {
    if (!this.foreground) {
      this.mic.stop().catch(() => {});
      this.port?.postMessageEvent('{"background":true}');
    }
  }

  aboutToDisappear(): void {
    this.port?.close();
    this.port = undefined;
    this.mic.stop().catch(() => {});
    radio.dispatch('{"cmd":"stop_link"}', this.ctx.filesDir);
  }

  async permission(mic: boolean, request: boolean): Promise<string> {
    const permissions: Permissions[] = mic ? ['ohos.permission.MICROPHONE'] :
      ['ohos.permission.APPROXIMATELY_LOCATION', 'ohos.permission.LOCATION'];
    const at = abilityAccessCtrl.createAtManager();
    const token = this.ctx.applicationInfo.accessTokenId;
    if (await at.checkAccessToken(token, permissions[0]) === 0) return 'granted';
    if (!request) return 'prompt';
    await at.requestPermissionsFromUser(this.ctx, permissions);
    return (await at.checkAccessToken(token, permissions[0])) === 0 ? 'granted' : 'denied';
  }

  async fetchData(a: Args): Promise<string> {
    const httpRequest = http.createHttp();
    let url = '';
    let credential = '';
    switch (a.service) {
      case 'radioid':
        if (!/^[A-Za-z0-9/-]{2,20}$/.test(a.query)) throw Error('呼号或 DMR ID 无效');
        const field = /^[0-9]+$/.test(a.query) ? 'id' : 'callsign';
        url = 'https://database.radioid.net/api/dmr/user/?page=1&per_page=10&' + field + '=' +
          encodeURIComponent(a.query) + '&' + field + '_sel=%3D';
        credential = await this.db.read('credential:radioid');
        break;
      case 'bm':
      case 'bmdevices':
      case 'bmprofile':
        if (!/^[a-zA-Z0-9-]{2,20}$/.test(a.query)) throw Error('呼号或设备 ID 无效');
        url = 'https://api.brandmeister.network/v2/' + (a.service === 'bm' ?
          'user/byCall/' + a.query.toLowerCase() : a.service === 'bmdevices' ?
          'device/byCall?callsign=' + a.query : 'device/' + a.query + '/profile');
        credential = await this.db.read('credential:brandmeister');
        break;
      case 'directory':
        if (!/^[a-zA-Z0-9-]+\.(txt|csv)$/.test(a.query)) throw Error('无效目录');
        url = 'https://www.dudetronics.com/ar-dns/' + a.query;
        break;
      case 'release': url = 'https://api.github.com/repos/StephenJose-Dai/WavePilot/releases/latest'; break;
      case 'ipv4': url = 'https://api.ipify.org'; break;
      case 'ipv6': url = 'https://api6.ipify.org'; break;
      default: throw Error('未知服务');
    }
    try {
      const headers: Record<string, string> = { 'User-Agent': 'WavePilot/26.12' };
      if (credential.length) {
        if (a.service === 'radioid') headers['X-API-Token'] = credential;
        else headers['Authorization'] = 'Bearer ' + credential;
      }
      const response = await httpRequest.request(url, {
        method: http.RequestMethod.GET, header: headers, expectDataType: http.HttpDataType.STRING,
        usingCache: false, connectTimeout: 8000, readTimeout: 14000
      });
      if (response.responseCode !== 200) throw Error('查询失败 · HTTP ' + response.responseCode);
      return JSON.stringify(response.result);
    } finally {
      httpRequest.destroy();
    }
  }

  async handle(m: Message): Promise<string> {
    const a = m.args;
    switch (m.cmd) {
      case 'vault_open': return this.db.open(this.ctx);
      case 'vault_setting': await this.db.put('setting:' + a.key, a.value); return 'null';
      case 'vault_credential': await this.db.put('credential:' + a.service, a.value); return 'null';
      case 'vault_history_list': return this.db.list(a.kind, a.offset);
      case 'vault_history_write': await this.db.write(a.rows); return 'null';
      case 'vault_prune': await this.db.prune(a.cutoff); return 'null';
      case 'store_secret': await this.db.put(scope(a.config), a.password); return 'null';
      case 'has_secret': return JSON.stringify((await this.db.read(scope(a.config))).length > 0);
      case 'fetch': return this.fetchData(a);
      case 'shell_action': await this.ctx.terminateSelf(); return 'null';
      case 'prepare_app_update':
        await this.ctx.openLink('https://github.com/StephenJose-Dai/WavePilot/releases/latest');
        return JSON.stringify('opened');
      case 'get_network_info':
        const hosts = await connection.getAddressesByName(a.host);
        return JSON.stringify({ serverIps: hosts.map((v: connection.NetAddress) => v.address) });
      case 'host_region':
        const places = await geoLocationManager.getAddressesFromLocation({
          latitude: a.lat, longitude: a.lon, maxItems: 1
        });
        if (places.length === 0) return '[]';
        const g = places[0];
        return JSON.stringify([g.administrativeArea, g.locality, g.subAdministrativeArea, g.subLocality]);
      case 'get_device_resources':
        return JSON.stringify({ os: 'HarmonyOS', arch: 'arm64', model: deviceInfo.productModel,
          osVersion: deviceInfo.osFullName, status: '设备信息已读取' });
      case 'device_access':
        return JSON.stringify(await this.permission(a.kind === 'mic', a.request));
      case 'locate':
        if (await this.permission(false, true) !== 'granted') throw Error('denied');
        const pos = await geoLocationManager.getCurrentLocation({
          priority: geoLocationManager.LocationRequestPriority.ACCURACY, timeoutMs: 15000
        });
        const coords: Record<string, number> = { 'longitude': pos.longitude, 'latitude': pos.latitude, 'accuracy': pos.accuracy };
        return JSON.stringify({ coords: coords, timestamp: pos.timeStamp });
      case 'mic':
        if (a.op === 'stop') { await this.mic.stop(a.id); return 'null'; }
        if (!this.foreground || !this.active || this.active !== a.token) throw Error('当前不能发射');
        if (a.op === 'start') await this.mic.start(a.id);
        return this.mic.read(a.id);
      case 'start_link':
        const ticket = ++this.pending;
        if (a.config.auth !== 'none' && !a.password) a.password = await this.db.read(scope(a.config));
        if (ticket !== this.pending) throw Error('会话已取消');
        this.active = a.token;
        break;
      case 'stop_link':
        this.pending++;
        this.active = '';
        this.mic.stop().catch(() => {});
        break;
    }
    const out: Result = JSON.parse(radio.dispatch(JSON.stringify(m), this.ctx.filesDir));
    if (out.error) throw Error(out.error);
    return JSON.stringify(out.value);
  }

  async respond(port: webview.WebMessagePort, text: string): Promise<void> {
    const message: Message = JSON.parse(text);
    let response: string;
    try {
      const body = await this.handle(message);
      response = '{"seq":' + message.seq + ',"value":' + body + '}';
    } catch (e) {
      response = JSON.stringify({ seq: message.seq, error: (e as Error).message || '操作失败' });
    }
    if (this.port === port) port.postMessageEvent(response);
  }

  connectPort(): void {
    this.port?.close();
    const ports = this.controller.createWebMessagePorts();
    const port = ports[0];
    this.port = port;
    port.onMessageEvent((value: webview.WebMessage) => {
      if (typeof value === 'string') this.respond(port, value).catch(() => {});
    });
    this.controller.postMessage('WavePilot', [ports[1]], '*');
  }

  build() {
    Column() {
      Web({ src: 'resource://rawfile/ui/index.html', controller: this.controller })
        .javaScriptAccess(true)
        .fileAccess(false)
        .domStorageAccess(true)
        .zoomAccess(false)
        .mediaPlayGestureAccess(false)
        .multiWindowAccess(false)
        .onLoadIntercept((event) => {
          const url = event.data.getRequestUrl();
          return event.data.isMainFrame() && !/^resource:\/\/rawfile\/ui\/index\.html$/.test(url);
        })
        .onPageEnd((event) => {
          if (event.url === 'resource://rawfile/ui/index.html') this.connectPort();
        })
        .width('100%').height('100%')
    }.width('100%').height('100%').backgroundColor('#0C1826')
  }
}
