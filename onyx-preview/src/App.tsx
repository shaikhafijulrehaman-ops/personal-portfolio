import OnyxRiddle from './components/originkit/ui/onyx-riddle'

export default function App() {
  return (
    <main className="flex h-dvh w-full items-center justify-center overflow-hidden bg-black text-white">
      <OnyxRiddle words={['HAFI']} font={{ fontFamily: 'Arial', fontWeight: 600, fontStyle: 'normal' }} />
    </main>
  )
}
