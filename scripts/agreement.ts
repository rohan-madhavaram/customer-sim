/** npm run agreement [sheet]   how often the judge agrees with your marks. Makes no model calls. */
import { formatAgreement, measureAgreement } from "../lib/calibration";

try {
  console.log(formatAgreement(measureAgreement(process.argv[2])));
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
