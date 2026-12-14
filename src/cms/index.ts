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
  buildWordPressPluginPhp,
  buildCodingAgentLinkPrompt,
  getCmsInstallGuide,
  formatCmsInstallGuide,
  type CmsBuilderId,
  type CmsInstallStep,
  type CmsInstallGuide,
} from "./adapters.js";
