export { AGENT_SITE_LABELS, AGENT_SITE_LABEL, defaultAgentHost } from "../config.js";

export {
  SITE_BUILDER_IDS,
  SITE_FRAMEWORK_IDS,
  SITE_BUILDERS,
  isSiteBuilderId,
  detectSitePlatform,
  probeSitePlatform,
  type SiteBuilderId,
  type SiteFrameworkId,
  type SitePlatformId,
  type PlatformKind,
  type DetectedPlatform,
  type PlatformReading,
} from "./detect.js";

export {
  CMS_BUILDER_IDS,
  isCmsBuilderId,
  getCmsBuilderName,
  listCmsBuilders,
  agentSiteEntryPoints,
  buildWordPressPluginPhp,
  buildCodingAgentLinkPrompt,
  getCmsInstallGuide,
  formatCmsInstallGuide,
  type AgentSiteEntryPoints,
  type CmsBuilderId,
  type CmsInstallStep,
  type CmsInstallGuide,
} from "./adapters.js";

export {
  LINK_SPOTS,
  linksToIndex,
  linksTo,
  showsDiscoveryLinkTo,
  linkSpotOf,
  showsLinkTo,
  checkSiteLinks,
  type LinkSpot,
  type SiteLinkCheckResult,
} from "./links.js";
