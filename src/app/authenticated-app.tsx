import App from "./App";
import { CloudHistoryGate } from "./chat/cloud-history-gate";

// The original authenticated page and cloud-history gate are one deferred
// route entry. Login never imports this business UI.
export default function AuthenticatedApp() {
  return <CloudHistoryGate><App /></CloudHistoryGate>;
}
