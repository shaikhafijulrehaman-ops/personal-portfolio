import { createRoot } from 'react-dom/client'
import OnyxRiddle from './components/originkit/ui/onyx-riddle'

export function mountCube(host: HTMLElement) {
  createRoot(host).render(
    <OnyxRiddle
      words={['HAFI']}
      font={{ fontFamily: 'Arial', fontWeight: 600, fontStyle: 'normal' }}
      background="transparent"
    />
  )
}
