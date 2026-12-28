import { CensaiPlanCard } from './CensaiPlanCard.jsx';

// The plans running in the background, live under Censai's messages, with
// Stop on each, and in words when a stop or a look at the plans failed.
// Shared by the pinned chat and Censai's chat windows on the board.
export function CensaiPlanCards({ watch, agents = [] }) {
  const { plans = [], stopping = null, stopError = '', pollError = '' } = watch || {};
  return (
    <>
      {plans.map((plan) => (
        <CensaiPlanCard key={plan.id} plan={plan} agents={agents} onStop={watch.stop} stopping={stopping === plan.id} />
      ))}
      {stopError && <p className="hb-censai-error" role="alert">{stopError}</p>}
      {pollError && <p className="hb-censai-error" role="status">{pollError}</p>}
    </>
  );
}
