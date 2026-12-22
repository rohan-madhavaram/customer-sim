/** Who built it and where to read more. Links with an empty href are not shown: fill them in when the URL exists. */
export const AUTHOR = "Rohan Madhavaram";

export const GITHUB_URL = "https://github.com/rohan-madhavaram/customer-sim";

export const LINKS = [
  { label: "GitHub", href: GITHUB_URL },
  { label: "Write-up", href: "https://github.com/rohan-madhavaram/customer-sim/blob/master/WRITEUP.md" },
  { label: "2-min video", href: "https://www.youtube.com/watch?v=-fGtZqAsbTs" },
].filter((l) => l.href);
