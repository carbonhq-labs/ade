export const REPO = "https://github.com/carbonhq-labs/ade";
// Published installers still live in the original release repository.
export const RELEASE_REPO = "https://github.com/matthieu-pm/carbonhq";
export const X_PROFILE = "https://x.com/carbonhq_";
export const INSTAGRAM = "https://www.instagram.com/carbonhq/";
export const LINKEDIN = "https://www.linkedin.com/company/carbonhq-global/";
export const DISCORD = "https://discord.gg/5sQJGntZc";

export const SITE = "https://carbonhq.sh";

/// The server install. `public/install.sh` resolves the newest `cli-v*` tag
/// itself, so this line never needs a version in it.
export const INSTALL_LINE = "curl -fsSL https://carbonhq.sh/install.sh | sh";

/// What the nav shows when GitHub cannot be asked. Bump it now and then so a
/// rate-limited render does not undercount by much.
export const STARS_FALLBACK = 0;
