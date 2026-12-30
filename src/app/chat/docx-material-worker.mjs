// All Word parsing and decompression runs in this dedicated disposable worker.
import "./pdf-material-guard.mjs";
import { browserOfficeLimits } from "./material-capacity.mjs";
import { readDocx } from "./docx-material-extract.mjs";
self.onmessage = async ({data}) => {
  try {
    const material = await readDocx(new Uint8Array(data.bytes), data.remainingChars, browserOfficeLimits("docx"));
    self.postMessage({status:material.truncated?"partial":"complete",material});
  } catch (error) {
    const reason=error instanceof Error?error.message:"parse failed";
    self.postMessage({status:reason.includes("limit")||reason==="size"?"limit":reason.startsWith("unsupported")?"unsupported":reason==="no readable body text"?"not_readable":"invalid",reason});
  }
};
