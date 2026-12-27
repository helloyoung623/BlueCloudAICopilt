// Dedicated bounded Excel text/cell worker. No formula execution or network.
import "./pdf-material-guard.mjs";
import { readXlsx } from "./xlsx-material-extract.mjs";
self.onmessage = async ({data}) => {
  try {
    const material = await readXlsx(new Uint8Array(data.bytes),data.remainingChars);
    self.postMessage({status:"complete",material});
  } catch(error) {
    const reason=error instanceof Error?error.message:"parse failed";
    self.postMessage({status:reason.includes("limit")||reason==="size"?"limit":reason.startsWith("unsupported")?"unsupported":reason==="no readable cells"?"not_readable":"invalid",reason});
  }
};
