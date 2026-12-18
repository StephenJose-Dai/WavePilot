import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import radio from 'libwavepilot.so';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/Index');
  }

  onBackground(): void {
    AppStorage.setOrCreate('foreground', false);
  }

  onForeground(): void {
    AppStorage.setOrCreate('foreground', true);
  }

  onDestroy(): void {
    radio.dispatch('{"cmd":"stop_link"}', this.context.filesDir);
  }
}
