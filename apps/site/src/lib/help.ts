const SITE_ORIGIN = "https://tabrunner.app";

let loaded = false;

/**
 * Loads the help center's script once. It opens the help in a panel beside any link with
 * `data-featury-open`; until it loads, or if it is blocked, the link goes to the help center.
 * Pinned to one version with its integrity hash. The key is public, works only on this address,
 * and has visit counting, browser errors and the floating button off.
 */
export function loadHelp(): void {
  if (loaded || window.location.origin !== SITE_ORIGIN) return;
  loaded = true;
  const script = document.createElement("script");
  script.async = true;
  script.src = "https://widget.featury.app/v1/loader/0.3.17.js";
  script.integrity = "sha384-+jLst5n4zwy/0LAA4E5CpuWFP1CUfeHK1y9a7aya+khL3oXmjN7f0HCDb6LkzHZz";
  script.crossOrigin = "anonymous";
  script.dataset.key = "fpk_1qfRQ8cy-bl8pteDwGobRGNFce4o2HjC";
  script.dataset.api = "https://widget.featury.app";
  document.head.append(script);
}
