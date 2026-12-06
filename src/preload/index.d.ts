import type { ProjectmBridge } from '../shared/ipc-channels'

declare global {
  interface Window {
    projectm: ProjectmBridge
  }
}

export {}
