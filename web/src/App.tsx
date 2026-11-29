import { TabBar } from './components/parts';
import { useNow, useRoute, useViews } from './lib/hooks';
import { Journal } from './screens/Journal';
import { Outlook } from './screens/Outlook';
import { Today } from './screens/Today';
import { Trends } from './screens/Trends';

export function App() {
  const route = useRoute();
  const state = useViews();
  const nowMs = useNow();
  return (
    <div className="app">
      <main>
        {route === 'today' && <Today state={state} nowMs={nowMs} />}
        {route === 'outlook' && <Outlook state={state} nowMs={nowMs} />}
        {route === 'journal' && <Journal state={state} nowMs={nowMs} />}
        {route === 'trends' && <Trends state={state} nowMs={nowMs} />}
      </main>
      <TabBar route={route} />
    </div>
  );
}
