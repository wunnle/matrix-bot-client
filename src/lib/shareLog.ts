import { Capacitor } from '@capacitor/core'
import { getConnectionLog } from './connectionLog'
import { getHangRecords } from './hangRecorder'
import { digestConnectionLog, digestHangRecord } from './logDigest'

/** This device's log as the message a tap on "Share logs" sends. */
export function sharedLogBody(): string {
  const platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web'
  const offset = -new Date().getTimezoneOffset() / 60
  const { previous, current } = getHangRecords()
  return [
    `Construct log from ${platform} ${window.innerWidth}x${window.innerHeight}, v${__CONSTRUCT_VERSION__}, sent ${new Date().toISOString().slice(0, 19)}Z. Times are UTC; local is UTC${offset < 0 ? '' : '+'}${offset}.`,
    `--- connection ---\n${digestConnectionLog(getConnectionLog())}`,
    `--- hang recorder ---\n${digestHangRecord('previous session', previous)}\n${digestHangRecord('this session', current)}`,
  ].join('\n\n')
}
