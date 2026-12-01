import { MediaServerScrobbleService } from "../mediaserver/mediaServerScrobbleService.js";
import { TraktScrobbleService } from "./traktScrobbleService.js";
import { SimklScrobbleService } from "./simklScrobbleService.js";

import { MdbListScrobbleService } from "./mdbListScrobbleService.js";
import { AddonPlayerScrobbleService } from "./addonEventDispatcher.js";

const providers = [
  MediaServerScrobbleService,
  TraktScrobbleService,
  SimklScrobbleService,
  MdbListScrobbleService,
  // Stremio add-ons that declare the "player" resource (Android AddonEventDispatcher).
  AddonPlayerScrobbleService
];

let stopped = false;

function enabledProviders() {
  return providers.filter((provider) => provider.isEnabled());
}

// Live TV channels are never scrobbled to Trakt, Simkl or a media server.
function isTrackable(context) {
  return !context?.liveTv;
}

export const TrackingScrobbleService = {
  isEnabled() {
    return enabledProviders().length > 0;
  },

  start(context) {
    stopped = false;
    if (!isTrackable(context)) return;
    enabledProviders().forEach((provider) => provider.start(context));
  },

  pause(context) {
    if (!isTrackable(context)) return;
    enabledProviders().forEach((provider) => provider.pause(context));
  },

  stop(context) {
    if (!isTrackable(context)) return;
    if (stopped) return;
    stopped = true;
    enabledProviders().forEach((provider) => provider.stop(context));
  },

  seeked(getContext) {
    if (AddonPlayerScrobbleService.isEnabled()) AddonPlayerScrobbleService.seeked(getContext);
  },

  cancel() {
    stopped = true;
    providers.forEach((provider) => provider.cancel());
  }
};
