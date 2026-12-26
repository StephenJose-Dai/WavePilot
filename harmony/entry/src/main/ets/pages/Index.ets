import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { wantAgent } from '@kit.AbilityKit';
import { Receiver } from '../Receiver';
import { util } from '@kit.ArkTS';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import statvfs from '@ohos.file.statvfs';
import hidebug from '@ohos.hidebug';
import { webview } from '@kit.ArkWeb';
import { abilityAccessCtrl, common, Permissions } from '@kit.AbilityKit';
import { geoLocationManager } from '@kit.LocationKit';
import { connection, http } from '@kit.NetworkKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import radio from 'libwavepilot.so';
import { Mic } from '../Mic';
import { PositionReceiver } from '../Position';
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
function capacity(bytes: number): string {
  return (bytes / 1073741824).toFixed(2) + ' GiB';
}

async function writeAll(fd: number, bytes: ArrayBuffer): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = await fs.write(fd, offset ? bytes.slice(offset) : bytes);
    if (!written) throw Error('文件写入失败');
    offset += written;
  }
  await fs.fsync(fd);
}

interface TransferProgress {
  version: string;
  phase: string;
  route: string;
  downloaded: number;
  total: number;
  speed: number;
}
interface TransferMessage {
  progress: TransferProgress;
}
class Args {
  size: number = 0;
  useSaved: boolean = false;
  content: string = '';
  name: string = '';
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
  private gnssReceiver: PositionReceiver = new PositionReceiver();
  private receiver: Receiver = new Receiver();
  private backgroundLink: boolean = false;

  async reserveAudio(): Promise<void> {
    if (this.backgroundLink) return;
    if (!canIUse('SystemCapability.ResourceSchedule.BackgroundTaskManager.ContinuousTask')) {
      this.port?.postMessageEvent('{"backgroundUnavailable":true}');
      return;
    }
    try {
      const target = await wantAgent.getWantAgent({
        wants: [{ bundleName: this.ctx.abilityInfo.bundleName, abilityName: 'EntryAbility' }],
        actionType: wantAgent.OperationType.START_ABILITY, requestCode: 741,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      });
      await backgroundTaskManager.startBackgroundRunning(this.ctx,
        backgroundTaskManager.BackgroundMode.AUDIO_PLAYBACK, target);
      this.backgroundLink = true;
    } catch (_) {
      this.port?.postMessageEvent('{"backgroundUnavailable":true}');
    }
  }

  releaseAudio(): void {
    this.receiver.stop();
    if (this.backgroundLink && canIUse('SystemCapability.ResourceSchedule.BackgroundTaskManager.ContinuousTask')) {
      this.backgroundLink = false;
      backgroundTaskManager.stopBackgroundRunning(this.ctx).catch(() => {});
    }
  }

  private active: string = '';
  private pending: number = 0;
  @StorageLink('foreground') @Watch('foregroundChanged') foreground: boolean = true;

  foregroundChanged(): void {
    if (this.foreground) this.receiver.stop();
    if (!this.foreground) {
      if (this.active) this.receiver.start(this.ctx.filesDir);
      this.gnssReceiver.stop();
      this.mic.stop().catch(() => {});
      this.port?.postMessageEvent('{"background":true}');
    }
  }

  aboutToDisappear(): void {
    this.releaseAudio();
    this.stopTransfer?.();
    this.gnssReceiver.stop();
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
    let raster = false;
    let url = '';
    let credential = '';
    switch (a.service) {
      case 'radioid':
        if (!/^[A-Za-z0-9/-]{2,20}$/.test(a.query)) throw Error('呼号或 DMR ID 无效');
        const field = /^[0-9]+$/.test(a.query) ? 'id' : 'callsign';
        url = 'https://database.radioid.net/api/dmr/user/?page=1&per_page=10&' + field + '=' +
          encodeURIComponent(a.query) + '&' + field + '_sel=%3D';
        if (a.useSaved) credential = await this.db.read('credential:radioid');
        break;
      case 'bm':
      case 'bmdevices':
      case 'bmprofile':
        if (!/^[a-zA-Z0-9-]{2,20}$/.test(a.query)) throw Error('呼号或设备 ID 无效');
        url = 'https://api.brandmeister.network/v2/' + (a.service === 'bm' ?
          'user/byCall/' + a.query.toLowerCase() : a.service === 'bmdevices' ?
          'device/byCall?callsign=' + a.query : 'device/' + a.query + '/profile');
        if (a.useSaved) credential = await this.db.read('credential:brandmeister');
        break;
      case 'directory':
        if (!/^[a-zA-Z0-9-]+\.(txt|csv)$/.test(a.query)) throw Error('无效目录');
        url = 'https://www.dudetronics.com/ar-dns/' + a.query;
        break;
      case 'rawfeed': url = 'https://raw.githubusercontent.com/StephenJose-Dai/WavePilot/wavepilot-updates/latest.json'; break;
      case 'cdnfeed': url = 'https://cdn.jsdelivr.net/gh/StephenJose-Dai/WavePilot@wavepilot-updates/latest.json'; break;
      case 'manifest': url = 'https://github.com/StephenJose-Dai/WavePilot/releases/latest/download/latest.json'; break;
      case 'release': url = 'https://api.github.com/repos/StephenJose-Dai/WavePilot/releases/latest'; break;
      case 'ipv4': url = 'https://api.ipify.org'; break;
      case 'ipv6': url = 'https://api6.ipify.org'; break;
      case 'custom_directory':
        if (!/^https?:\/\/[a-zA-Z0-9.[\]:_-]+\//.test(a.query)) throw Error('无效目录地址');
        url = a.query;
        break;
      case 'gazetteer':
        if (!/^(manifest|base|[0-9]{1,3})\.json$/.test(a.query)) throw Error('地名文件名无效');
        url = 'https://stephenjose-dai.github.io/WavePilot/geo-data/' + a.query;
        break;
      case 'weather': url = 'https://api.open-meteo.com/v1/forecast?'; break;
      case 'amap_static': url = 'https://restapi.amap.com/v3/staticmap?'; raster = true; break;
      case 'amap_registered': url = 'https://restapi.amap.com/v3/geocode/geo?'; break;
      case 'amap_region': url = 'https://restapi.amap.com/v3/geocode/regeo?'; break;
      case 'tdt_registered':
      case 'tdt_region': url = 'https://api.tianditu.gov.cn/geocoder?'; break;
      default:
        const tile = /^tdt_tile_([0-7])_(vec|cva|img|cia)$/.exec(a.service);
        if (!tile) throw Error('未知服务');
        url = 'https://t' + tile[1] + '.tianditu.gov.cn/' + tile[2] + '_w/wmts?';
        raster = true;
    }
    if (url.endsWith('?')) {
      if (!/^[a-zA-Z0-9%&=+.*_-]{1,4096}$/.test(a.query)) throw Error('查询参数无效');
      url += a.query;
    }
    const httpRequest = http.createHttp();
    try {
      const headers: Record<string, string> = { 'User-Agent': 'WavePilot/26.12' };
      if (credential.length) {
        if (a.service === 'radioid') headers['X-API-Token'] = credential;
        else headers['Authorization'] = 'Bearer ' + credential;
      }
      const response = await httpRequest.request(url, {
        method: http.RequestMethod.GET, header: headers,
        expectDataType: raster ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING,
        maxLimit: 8 * 1024 * 1024,
        usingCache: false, connectTimeout: 8000, readTimeout: 14000
      });
      if (a.service === 'bm' && response.responseCode === 404) return JSON.stringify('null');
      if (response.responseCode !== 200) throw Error('查询失败 · HTTP ' + response.responseCode);
      if (a.service === 'gazetteer' && a.query !== 'manifest.json') {
        const content = new util.TextEncoder().encodeInto(response.result as string);
        if (content.byteLength !== a.size) throw Error('地名数据不完整');
        const digest = cryptoFramework.createMd('SHA256');
        await digest.update({ data: content });
        const hash = (await digest.digest()).data;
        let sha = '';
        for (let i = 0; i < hash.length; ++i) sha += hash[i].toString(16).padStart(2, '0');
        if (sha !== a.key) throw Error('地名数据校验失败');
      }
      if (raster) {
        const bytes = new Uint8Array(response.result as ArrayBuffer);
        return JSON.stringify(await new util.Base64Helper().encodeToString(bytes));
      }
      return JSON.stringify(response.result);
    } finally {
      httpRequest.destroy();
    }
  }

  private stopTransfer?: () => void;
  private readyFile: string = '';

  async fetchPackage(a: Args): Promise<string> {
    if (this.stopTransfer) throw Error('正在下载更新');
    if (!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(a.query) ||
        a.name !== 'WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-' + a.query + '.hap' ||
        !/^[0-9a-f]{64}$/.test(a.value ?? '') || !(a.offset > 0 && a.offset < 2147483648)) {
      throw Error('更新清单无效');
    }
    const relay = a.service === 'fast1' ? 'https://gh-proxy.com/' : a.service === 'fast2' ? 'https://ghfast.top/' : '';
    const route = a.service === 'fast1' ? '加速 1' : a.service === 'fast2' ? '加速 2' : '直连';
    const url = relay + 'https://github.com/StephenJose-Dai/WavePilot/releases/download/v' + a.query + '/' + a.name;
    const path = this.ctx.cacheDir + '/wavepilot-update.hap';
    const req = http.createHttp();
    let cancelled = false;
    const started = Date.now();
    let received = 0;
    let last = Date.now();
    let before = 0;
    const report = (phase: string): void => {
      const now = Date.now();
      if (phase === 'download' && now - last < 200) return;
      const speed = (received - before) * 1000 / Math.max(1, now - last);
      const message: TransferMessage = { progress: { version: a.query,
        phase: phase, route: route, downloaded: received, total: a.offset, speed: speed } };
      this.port?.postMessageEvent(JSON.stringify(message));
      before = received;
      last = now;
    };
    this.readyFile = '';
    this.stopTransfer = (): void => { cancelled = true; };
    try {
      const out = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try {
        if (cancelled) throw Error('已取消下载');
        await new Promise<void>((resolve, reject) => {
          let closed = false;
          let ended = false;
          let ok = false;
          const finish = (problem: string): void => {
            if (closed) return;
            if (problem.length > 0) {
              closed = true;
              reject(new Error(problem));
            } else if (ok && ended) {
              closed = true;
              resolve();
            }
          };
          this.stopTransfer = (): void => { cancelled = true; finish('已取消下载'); };
          req.on('dataReceive', (chunk: ArrayBuffer) => {
            if (closed || cancelled) return;
            try {
              if (received + chunk.byteLength > a.offset || fs.writeSync(out.fd, chunk) !== chunk.byteLength) {
                finish('更新包大小不符或写入失败');
                return;
              }
              received += chunk.byteLength;
              if (a.service !== 'fast2' && received < 131072 && Date.now() - started > 10500) {
                finish('下载线路过慢');
                return;
              }
              report('download');
            } catch (_) { finish('写入更新包失败'); }
          });
          req.on('dataEnd', () => { ended = true; finish(''); });
          req.requestInStream(url, { method: http.RequestMethod.GET, usingCache: false,
            connectTimeout: 4200, readTimeout: 9000 }).then((code: number) => {
            ok = code === 200;
            finish(ok ? '' : '下载失败 · HTTP ' + code);
          }).catch(() => { finish('下载更新失败，请检查网络'); });
        });
      } finally {
        req.destroy();
        await fs.close(out);
      }
      if (received !== a.offset) throw Error('下载不完整');
      report('verify');
      const md = cryptoFramework.createMd('SHA256');
      const input = await fs.open(path, fs.OpenMode.READ_ONLY);
      try {
        const buffer = new ArrayBuffer(131072);
        while (!cancelled) {
          const n = await fs.read(input.fd, buffer);
          if (n === 0) break;
          await md.update({ data: new Uint8Array(buffer, 0, n) });
        }
      } finally {
        await fs.close(input);
      }
      const hash = (await md.digest()).data;
      let sha = '';
      for (let i = 0; i < hash.length; ++i) sha += hash[i].toString(16).padStart(2, '0');
      if (cancelled) throw Error('已取消下载');
      if (sha !== a.value) throw Error('安装包校验失败');
      this.readyFile = a.name;
      return JSON.stringify({ status: 'ready', file: a.name, size: received });
    } finally {
      if (!this.readyFile && await fs.access(path)) await fs.unlink(path).catch(() => {});
      this.stopTransfer = undefined;
    }
  }

  async savePackage(a: Args): Promise<string> {
    if (!this.readyFile || a.name !== this.readyFile) throw Error('请先下载更新');
    const options = new picker.DocumentSaveOptions();
    options.newFileNames = [a.name];
    const files = await new picker.DocumentViewPicker(this.ctx).save(options);
    if (!files.length) return 'false';
    const out = await fs.open(files[0], fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    try {
      await fs.copyFile(this.ctx.cacheDir + '/wavepilot-update.hap', out.fd);
    } finally {
      await fs.close(out);
    }
    return JSON.stringify(a.name);
  }

  async report(a: Args): Promise<string> {
    if (!/^[0-9a-f]{32}$/.test(a.id) || !/^WavePilot-(QSO-[A-Za-z0-9-]{1,80}|system-logs)\.(csv|xls|xlsx|txt)$/.test(a.name)
      || a.size <= 0 || a.size > 2147483647 || a.content.length > 131072) throw Error('无效的导出请求');
    const path = this.ctx.cacheDir + '/WP-' + a.id + '.part';
    if (a.op === 'clear') {
      if (await fs.access(path)) await fs.unlink(path);
      return 'true';
    }
    if (a.offset !== 0 && (await fs.stat(path)).size !== a.offset) throw Error('分块顺序异常');
    if (a.op === 'write') {
      const bytes = new util.Base64Helper().decodeSync(a.content);
      if (!bytes.length || bytes.length + a.offset > a.size) throw Error('数据长度异常');
      const tmp = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY |
        (a.offset ? fs.OpenMode.APPEND : fs.OpenMode.TRUNC));
      try {
        await writeAll(tmp.fd, bytes.buffer as ArrayBuffer);
      } finally {
        await fs.close(tmp);
      }
      return 'true';
    }
    if (a.op !== 'finish' || a.offset !== a.size) throw Error('文件尚未写完');
    return this.saveExport(path, a.name, a.size);
  }

  private savingExport: boolean = false;

  private async saveExport(path: string, name: string, size: number): Promise<string> {
    if (this.savingExport) throw Error('请等待上次导出完成');
    this.savingExport = true;
    try {
      if (size <= 0 || (await fs.stat(path)).size !== size) throw Error('导出文件长度异常');
      const dir = this.ctx.filesDir + '/Exports';
      if (!await fs.access(dir)) await fs.mkdir(dir);
      const dot = name.lastIndexOf('.');
      for (let n = 0; n < 10000; ++n) {
        const file = dir + '/' + (n === 0 ? name : name.slice(0, dot) + ' (' + n + ')' + name.slice(dot));
        if (await fs.access(file)) continue;
        const out = await fs.open(file, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE);
        let complete = false;
        try {
          await fs.copyFile(path, out.fd);
          await fs.fsync(out.fd);
          if ((await fs.stat(out.fd)).size !== size) throw Error('文件未完整保存');
          complete = true;
        } finally {
          await fs.close(out);
          if (!complete) await fs.unlink(file).catch(() => {});
        }
        return JSON.stringify(file);
      }
      throw Error('同名文件过多');
    } finally {
      this.savingExport = false;
    }
  }

  async exportFile(a: Args): Promise<string> {
    const recording = /^WP-[a-zA-Z0-9_-]{1,147}\.(flac|aiff|wav)$/.test(a.name);
    if (!recording) {
      throw Error('无效的导出名称');
    }
    const path = this.ctx.filesDir + '/Recordings/' + a.name;
    if (!await fs.access(path)) throw Error('未找到录音文件');
    return this.saveExport(path, a.name, (await fs.stat(path)).size);
  }

  async backup(url: string): Promise<string> {
    if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\//.test(url)) throw Error('仅接受 HTTPS 文件地址');
    const req = http.createHttp();
    try {
      const response = await req.request(url, {
        expectDataType: http.HttpDataType.ARRAY_BUFFER, maxLimit: 16 * 1024 * 1024,
        connectTimeout: 4000, readTimeout: 8000
      });
      const data = response.result as ArrayBuffer;
      const bytes = new Uint8Array(data);
      if (response.responseCode !== 200 || bytes.length < 64 || bytes[0] !== 127 || bytes[1] !== 69 ||
        bytes[2] !== 76 || bytes[3] !== 70 || bytes[4] !== 2 || bytes[5] !== 1 ||
        bytes[16] !== 3 || bytes[17] !== 0 || bytes[18] !== 183 || bytes[19] !== 0) {
        throw Error('未找到匹配的 ARM64 动态库');
      }
      // The downloaded bytes remain an inert backup. Use the built-in codec for all radio traffic.
      const md = cryptoFramework.createMd('SHA256');
      await md.update({ data: bytes });
      const hash = (await md.digest()).data;
      let sha = '';
      for (let i = 0; i < hash.length; ++i) sha += hash[i].toString(16).padStart(2, '0');
      const dir = this.ctx.filesDir + '/PluginBackups';
      if (!await fs.access(dir)) await fs.mkdir(dir);
      const path = dir + '/vocoder_plugin.ohos.arm64-' + sha + '.bin';
      const output = await fs.open(path, fs.OpenMode.WRITE_ONLY | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      try {
        await writeAll(output.fd, data);
      } finally {
        await fs.close(output);
      }
      return JSON.stringify({ path: path, sha256: sha });
    } finally {
      req.destroy();
    }
  }

  async resources(): Promise<string> {
    const info: Record<string, string> = {
      'os': 'HarmonyOS', 'arch': 'arm64', 'model': deviceInfo.productModel,
      'osVersion': deviceInfo.osFullName, 'status': '设备信息已读取'
    };
    try {
      const mem = hidebug.getSystemMemInfo();
      info['ramTotal'] = capacity(Number(mem.totalMem) * 1024);
      info['ramAvailable'] = capacity(Number(mem.availableMem) * 1024);
      info['ramAvailableNote'] = '系统可用内存';
    } catch {
      info['status'] = '部分信息不可用';
    }
    try {
      const size = await statvfs.getTotalSize(this.ctx.filesDir);
      const free = await statvfs.getFreeSize(this.ctx.filesDir);
      info['storageTotal'] = capacity(size);
      info['storageUsed'] = capacity(size - free);
      info['storageAvailable'] = capacity(free);
      info['note'] = '存储数据为应用所在分区的容量';
    } catch {
      info['status'] = '部分信息不可用';
    }
    return JSON.stringify(info);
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
      case 'plugin_backup': return this.backup(a.query);
      case 'export_chunk': return this.report(a);
      case 'export_file': return this.exportFile(a);
      case 'open_https':
        if (!/^https:\/\/[a-zA-Z0-9.-]+(\/|$)/.test(a.query)) throw Error('仅支持 HTTPS 网页');
        await this.ctx.openLink(a.query);
        return 'null';
      case 'shell_action': await this.ctx.terminateSelf(); return 'null';
      case 'prepare_app_update': return this.fetchPackage(a);
      case 'cancel_app_update': this.stopTransfer?.(); return 'true';
      case 'install_app_update': return this.savePackage(a);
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
      case 'get_device_resources': return this.resources();
      case 'device_access':
        return JSON.stringify(await this.permission(a.kind === 'mic', a.request));
      case 'stop_location':
        this.gnssReceiver.stop();
        return 'null';
      case 'locate':
        if (await this.permission(false, a.request) !== 'granted') {
          this.gnssReceiver.stop();
          throw Error('denied');
        }
        if (!this.foreground) return '{"waiting":true}';
        return this.gnssReceiver.read();
      case 'mic':
        if (a.op === 'stop') { await this.mic.stop(a.id); return 'null'; }
        if (!this.foreground || !this.active || this.active !== a.token) throw Error('当前不能发射');
        if (a.op === 'start') await this.mic.start(a.id);
        return this.mic.read(a.id);
      case 'output_gain': this.receiver.volume = Math.max(0, Math.min(2, a.offset)); return 'true';
      case 'start_link':
        const ticket = ++this.pending;
        if (a.config.auth !== 'none' && !a.password) a.password = await this.db.read(scope(a.config));
        if (ticket !== this.pending) throw Error('会话已取消');
        await this.reserveAudio();
        if (ticket !== this.pending) {
          if (!this.active) this.releaseAudio();
          throw Error('会话已取消');
        }
        this.active = a.token;
        if (!this.foreground) this.receiver.start(this.ctx.filesDir);
        break;
      case 'stop_link':
        this.releaseAudio();
        this.pending++;
        this.active = '';
        this.mic.stop().catch(() => {});
        break;
    }
    const out: Result = JSON.parse(radio.dispatch(JSON.stringify(m), this.ctx.filesDir));
    if (out.error) {
      if (m.cmd === 'start_link') this.releaseAudio();
      throw Error(out.error);
    }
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
