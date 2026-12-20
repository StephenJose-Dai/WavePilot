import { geoLocationManager } from '@kit.LocationKit';

// Foreground subscription. A read by ArkWeb never restarts satellite acquisition.
export class PositionReceiver {
  private watching: boolean = false;
  private reporting: boolean = false;
  private lastGnss?: geoLocationManager.Location;
  private lastOther?: geoLocationManager.Location;
  private used: string[] = [];
  private statusAt: number = 0;
  private idle: number = -1;

  private onStatus = (status: geoLocationManager.SatelliteStatusInfo): void => {
    if (!this.reporting) return;
    const systems = status.satelliteConstellation;
    const flags = status.satelliteAdditionalInfo;
    const labels: string[] = ['', 'GPS', 'SBAS', 'GLONASS', 'QZSS', '北斗', 'Galileo', 'IRNSS'];
    const used: string[] = [];
    if (systems && flags) {
      for (let i = 0; i < Math.min(systems.length, flags.length); i++) {
        if ((flags[i] & geoLocationManager.SatelliteAdditionalInfo.SATELLITES_ADDITIONAL_INFO_USED_IN_FIX) === 0) continue;
        const label = labels[systems[i]];
        if (!label || used.includes(label)) continue;
        if (systems[i] === geoLocationManager.SatelliteConstellationCategory.CONSTELLATION_CATEGORY_BEIDOU) {
          used.unshift(label);
        } else {
          used.push(label);
        }
      }
    }
    this.used = used;
    this.statusAt = Date.now();
  };

  private onPosition = (p: geoLocationManager.Location): void => {
    if (!this.watching || !Number.isFinite(p.accuracy) || p.accuracy <= 0 ||
      !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude) ||
      Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180 ||
      !Number.isFinite(p.timeStamp) || Math.abs(Date.now() - p.timeStamp) > 25000) return;
    if (p.sourceType === geoLocationManager.LocationSourceType.GNSS) {
      if (!this.lastGnss || this.lastGnss.timeStamp <= p.timeStamp) this.lastGnss = p;
    } else if (!this.lastOther || this.lastOther.timeStamp <= p.timeStamp) {
      this.lastOther = p;
    }
  };

  stop(): void {
    clearTimeout(this.idle);
    if (this.watching) {
      try { geoLocationManager.off('locationChange', this.onPosition); } catch {}
    }
    if (this.reporting) {
      try { geoLocationManager.off('satelliteStatusChange', this.onStatus); } catch {}
    }
    this.watching = false;
    this.reporting = false;
    this.lastGnss = undefined;
    this.lastOther = undefined;
    this.used = [];
    this.statusAt = 0;
  }

  async read(): Promise<string> {
    if (!geoLocationManager.isLocationEnabled()) {
      this.stop();
      throw Error('系统定位服务已关闭');
    }
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), 45000);
    if (!this.watching) {
      try {
        const request: geoLocationManager.LocationRequest = {
          priority: geoLocationManager.LocationRequestPriority.ACCURACY, timeInterval: 1, distanceInterval: 0
        };
        geoLocationManager.on('locationChange', request, this.onPosition);
        this.watching = true;
        // onPosition applies the same 25-second age and accuracy checks as live fixes.
        try { this.onPosition(geoLocationManager.getLastLocation()); } catch {}
      } catch {
        const single = await geoLocationManager.getCurrentLocation({
          priority: geoLocationManager.LocationRequestPriority.ACCURACY, timeoutMs: 12000
        });
        return this.format(single, []);
      }
      try {
        geoLocationManager.on('satelliteStatusChange', this.onStatus);
        this.reporting = true;
      } catch {
        // A device can provide a position without revealing satellite telemetry.
      }
    }
    const now = Date.now();
    const g = this.lastGnss;
    const other = this.lastOther;
    if (g && Math.abs(now - g.timeStamp) <= 25000) {
      const matched = Math.abs(this.statusAt - g.timeStamp) <= 1500 ? this.used : [];
      if (!other || Math.abs(now - other.timeStamp) > 25000) return this.format(g, matched);
      const fine = g.accuracy <= 500;
      const otherFine = other.accuracy <= 500;
      if (fine !== otherFine) return fine ? this.format(g, matched) : this.format(other, []);
      const limit = matched.includes('北斗') ? Math.max(50, other.accuracy * 2) : Math.max(20, other.accuracy * 1.25);
      if (g.timeStamp > other.timeStamp + 6000 ||
        (g.timeStamp + 6000 >= other.timeStamp && g.accuracy <= limit)) return this.format(g, matched);
    }
    if (other && Math.abs(now - other.timeStamp) <= 25000) return this.format(other, []);
    return '{"waiting":true}';
  }

  private format(p: geoLocationManager.Location, systems: string[]): string {
    const coords: Record<string, number> = { 'longitude': p.longitude, 'latitude': p.latitude, 'accuracy': p.accuracy };
    const source = systems.includes('北斗') ? '鸿蒙北斗参与定位' :
      (p.sourceType === geoLocationManager.LocationSourceType.GNSS ? '鸿蒙 GNSS' : '鸿蒙系统定位');
    return JSON.stringify({ coords: coords, timestamp: p.timeStamp, source: source, systems: systems });
  }
}
