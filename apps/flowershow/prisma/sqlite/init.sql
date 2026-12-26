-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "username" TEXT NOT NULL,
    "gh_username" TEXT,
    "email" TEXT,
    "email_verified" DATETIME,
    "discord_id" TEXT,
    "image" TEXT,
    "role" TEXT NOT NULL DEFAULT 'USER',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "cancel_bonus_granted_at" DATETIME,
    "storage_pool_warning_sent_at" DATETIME,
    "stripe_customer_id" TEXT,
    "account_plan_grant" TEXT
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "stripe_customer_id" TEXT NOT NULL,
    "stripe_subscription_id" TEXT NOT NULL,
    "stripe_price_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "interval" TEXT NOT NULL,
    "current_period_start" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_period_end" DATETIME NOT NULL,
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "consolidated_at" DATETIME,
    CONSTRAINT "Subscription_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccountSubscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "stripe_customer_id" TEXT NOT NULL,
    "stripe_subscription_id" TEXT NOT NULL,
    "stripe_price_id" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "interval" TEXT NOT NULL,
    "site_allowance" INTEGER,
    "status" TEXT NOT NULL,
    "current_period_start" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "current_period_end" DATETIME NOT NULL,
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "AccountSubscription_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "refresh_token_expires_in" INTEGER,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,
    "oauth_token_secret" TEXT,
    "oauth_token" TEXT,
    CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" DATETIME NOT NULL,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Site" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "gh_repository" TEXT,
    "gh_branch" TEXT,
    "subdomain" TEXT NOT NULL,
    "custom_domain" TEXT,
    "custom_domain_live_at" DATETIME,
    "root_dir" TEXT,
    "project_name" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    "user_id" TEXT NOT NULL,
    "enable_comments" BOOLEAN NOT NULL DEFAULT false,
    "giscus_repo_id" TEXT,
    "giscus_category_id" TEXT,
    "enable_search" BOOLEAN NOT NULL DEFAULT false,
    "enable_rss" BOOLEAN NOT NULL DEFAULT false,
    "show_sidebar" BOOLEAN NOT NULL DEFAULT true,
    "plan" TEXT NOT NULL DEFAULT 'FREE',
    "plan_source" TEXT,
    "covered_by_account_plan" BOOLEAN NOT NULL DEFAULT false,
    "storage_allowance_bytes" BIGINT,
    "storage_warning_sent_at" DATETIME,
    "tree" JSONB,
    "privacy_mode" TEXT NOT NULL DEFAULT 'PUBLIC',
    "access_password_hash" TEXT,
    "access_password_updated_at" DATETIME,
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "syntax_mode" TEXT NOT NULL DEFAULT 'auto',
    "show_built_with_button" BOOLEAN NOT NULL DEFAULT true,
    "show_raw_link" BOOLEAN NOT NULL DEFAULT false,
    "config_json" JSONB DEFAULT '{}',
    "content_version" INTEGER NOT NULL DEFAULT 0,
    "is_temporary" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" DATETIME,
    "anonymous_owner_id" TEXT,
    "anon_creator_ip_hash" TEXT,
    "installation_repository_id" TEXT,
    CONSTRAINT "Site_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Site_installation_repository_id_fkey" FOREIGN KEY ("installation_repository_id") REFERENCES "GitHubInstallationRepository" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Blob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "app_path" TEXT,
    "permalink" TEXT,
    "size" INTEGER NOT NULL,
    "sha" TEXT NOT NULL,
    "metadata" JSONB,
    "extension" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "Blob_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Link" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "source_blob_id" TEXT NOT NULL,
    "target_path" TEXT NOT NULL,
    "target_blob_id" TEXT,
    "link_type" TEXT NOT NULL,
    CONSTRAINT "Link_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Link_source_blob_id_fkey" FOREIGN KEY ("source_blob_id") REFERENCES "Blob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Link_target_blob_id_fkey" FOREIGN KEY ("target_blob_id") REFERENCES "Blob" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "blob_id" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    CONSTRAINT "Tag_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Tag_blob_id_fkey" FOREIGN KEY ("blob_id") REFERENCES "Blob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Annotation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "exact" TEXT NOT NULL,
    "prefix" TEXT NOT NULL DEFAULT '',
    "suffix" TEXT NOT NULL DEFAULT '',
    "start_offset" INTEGER NOT NULL,
    "end_offset" INTEGER NOT NULL,
    "blob_sha" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "resolved_at" DATETIME,
    "resolved_by" TEXT,
    "note" TEXT NOT NULL,
    "author_name" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Annotation_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AnnotationReply" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "annotation_id" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "author_name" TEXT,
    "by_owner" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnnotationReply_annotation_id_fkey" FOREIGN KEY ("annotation_id") REFERENCES "Annotation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SiteOwnerCode" (
    "code_hash" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteOwnerCode_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SiteMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'VIEWER',
    "invited_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteMember_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SiteMember_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SiteInvite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'VIEWER',
    "token_hash" TEXT NOT NULL,
    "invited_by" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SiteInvite_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Publish" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "site_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" DATETIME,
    "git_commit_sha" TEXT,
    "git_commit_message" TEXT,
    "legacy" BOOLEAN NOT NULL DEFAULT false,
    "user_id" TEXT,
    CONSTRAINT "Publish_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Publish_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PublishFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "publish_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "change_type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'uploading',
    "error" TEXT,
    "presigned_url_expires_at" DATETIME,
    CONSTRAINT "PublishFile_publish_id_fkey" FOREIGN KEY ("publish_id") REFERENCES "Publish" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeviceCode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "device_code" TEXT NOT NULL,
    "user_code" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "interval" INTEGER NOT NULL DEFAULT 5,
    "user_id" TEXT,
    "authorized" BOOLEAN NOT NULL DEFAULT false,
    "authorized_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeviceCode_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccessToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "token" TEXT NOT NULL,
    "name" TEXT,
    "type" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "last_used_at" DATETIME,
    "expires_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccessToken_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GitHubInstallation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "installation_id" BIGINT NOT NULL,
    "account_type" TEXT NOT NULL,
    "account_login" TEXT NOT NULL,
    "account_id" BIGINT NOT NULL,
    "user_id" TEXT NOT NULL,
    "suspended_at" DATETIME,
    "suspended_by" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "GitHubInstallation_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GitHubInstallationRepository" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "installation_id" TEXT NOT NULL,
    "repository_id" BIGINT NOT NULL,
    "repository_name" TEXT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "is_private" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GitHubInstallationRepository_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "GitHubInstallation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OAuthClient" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "client_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "uri" TEXT,
    "logo_uri" TEXT,
    "redirect_uris" JSONB NOT NULL,
    "metadata_fetched_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "OAuthGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" DATETIME,
    "revoked_at" DATETIME,
    CONSTRAINT "OAuthGrant_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OAuthGrant_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "OAuthClient" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OAuthPendingRequest" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "client_id" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "OAuthAuthorizationCode" (
    "code_hash" TEXT NOT NULL PRIMARY KEY,
    "grant_id" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "used_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OAuthAuthorizationCode_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "OAuthGrant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OAuthToken" (
    "token_hash" TEXT NOT NULL PRIMARY KEY,
    "grant_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "used_at" DATETIME,
    "scope" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OAuthToken_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "OAuthGrant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OAuthRateLimit" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_discord_id_key" ON "User"("discord_id");

-- CreateIndex
CREATE UNIQUE INDEX "User_stripe_customer_id_key" ON "User"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_site_id_key" ON "Subscription"("site_id");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripe_customer_id_key" ON "Subscription"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripe_subscription_id_key" ON "Subscription"("stripe_subscription_id");

-- CreateIndex
CREATE INDEX "Subscription_site_id_idx" ON "Subscription"("site_id");

-- CreateIndex
CREATE UNIQUE INDEX "AccountSubscription_user_id_key" ON "AccountSubscription"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "AccountSubscription_stripe_subscription_id_key" ON "AccountSubscription"("stripe_subscription_id");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE UNIQUE INDEX "Site_subdomain_key" ON "Site"("subdomain");

-- CreateIndex
CREATE UNIQUE INDEX "Site_custom_domain_key" ON "Site"("custom_domain");

-- CreateIndex
CREATE INDEX "Site_user_id_idx" ON "Site"("user_id");

-- CreateIndex
CREATE INDEX "Site_installation_repository_id_idx" ON "Site"("installation_repository_id");

-- CreateIndex
CREATE INDEX "Site_expires_at_idx" ON "Site"("expires_at");

-- CreateIndex
CREATE INDEX "Site_anonymous_owner_id_idx" ON "Site"("anonymous_owner_id");

-- CreateIndex
CREATE INDEX "Site_anon_creator_ip_hash_created_at_idx" ON "Site"("anon_creator_ip_hash", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "Site_user_id_project_name_key" ON "Site"("user_id", "project_name");

-- CreateIndex
CREATE INDEX "Blob_site_id_idx" ON "Blob"("site_id");

-- CreateIndex
CREATE INDEX "Blob_site_id_permalink_idx" ON "Blob"("site_id", "permalink");

-- CreateIndex
CREATE UNIQUE INDEX "Blob_site_id_path_key" ON "Blob"("site_id", "path");

-- CreateIndex
CREATE INDEX "Link_site_id_idx" ON "Link"("site_id");

-- CreateIndex
CREATE INDEX "Link_target_blob_id_idx" ON "Link"("target_blob_id");

-- CreateIndex
CREATE UNIQUE INDEX "Link_source_blob_id_target_path_key" ON "Link"("source_blob_id", "target_path");

-- CreateIndex
CREATE INDEX "Tag_site_id_identity_idx" ON "Tag"("site_id", "identity");

-- CreateIndex
CREATE INDEX "Tag_blob_id_idx" ON "Tag"("blob_id");

-- CreateIndex
CREATE UNIQUE INDEX "Tag_blob_id_identity_key" ON "Tag"("blob_id", "identity");

-- CreateIndex
CREATE INDEX "Annotation_site_id_path_idx" ON "Annotation"("site_id", "path");

-- CreateIndex
CREATE INDEX "Annotation_site_id_status_idx" ON "Annotation"("site_id", "status");

-- CreateIndex
CREATE INDEX "AnnotationReply_annotation_id_idx" ON "AnnotationReply"("annotation_id");

-- CreateIndex
CREATE INDEX "SiteOwnerCode_expires_at_idx" ON "SiteOwnerCode"("expires_at");

-- CreateIndex
CREATE INDEX "SiteMember_user_id_idx" ON "SiteMember"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "SiteMember_site_id_user_id_key" ON "SiteMember"("site_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "SiteInvite_token_hash_key" ON "SiteInvite"("token_hash");

-- CreateIndex
CREATE INDEX "SiteInvite_email_idx" ON "SiteInvite"("email");

-- CreateIndex
CREATE UNIQUE INDEX "SiteInvite_site_id_email_key" ON "SiteInvite"("site_id", "email");

-- CreateIndex
CREATE INDEX "Publish_site_id_started_at_idx" ON "Publish"("site_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "Publish_user_id_idx" ON "Publish"("user_id");

-- CreateIndex
CREATE INDEX "PublishFile_publish_id_status_idx" ON "PublishFile"("publish_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceCode_device_code_key" ON "DeviceCode"("device_code");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceCode_user_code_key" ON "DeviceCode"("user_code");

-- CreateIndex
CREATE INDEX "DeviceCode_device_code_idx" ON "DeviceCode"("device_code");

-- CreateIndex
CREATE INDEX "DeviceCode_user_code_idx" ON "DeviceCode"("user_code");

-- CreateIndex
CREATE INDEX "DeviceCode_expires_at_idx" ON "DeviceCode"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "AccessToken_token_key" ON "AccessToken"("token");

-- CreateIndex
CREATE INDEX "AccessToken_user_id_idx" ON "AccessToken"("user_id");

-- CreateIndex
CREATE INDEX "AccessToken_token_idx" ON "AccessToken"("token");

-- CreateIndex
CREATE INDEX "GitHubInstallation_user_id_idx" ON "GitHubInstallation"("user_id");

-- CreateIndex
CREATE INDEX "GitHubInstallation_installation_id_idx" ON "GitHubInstallation"("installation_id");

-- CreateIndex
CREATE INDEX "GitHubInstallation_account_id_idx" ON "GitHubInstallation"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubInstallation_installation_id_user_id_key" ON "GitHubInstallation"("installation_id", "user_id");

-- CreateIndex
CREATE INDEX "GitHubInstallationRepository_installation_id_idx" ON "GitHubInstallationRepository"("installation_id");

-- CreateIndex
CREATE INDEX "GitHubInstallationRepository_repository_full_name_idx" ON "GitHubInstallationRepository"("repository_full_name");

-- CreateIndex
CREATE INDEX "GitHubInstallationRepository_repository_id_idx" ON "GitHubInstallationRepository"("repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "GitHubInstallationRepository_installation_id_repository_id_key" ON "GitHubInstallationRepository"("installation_id", "repository_id");

-- CreateIndex
CREATE UNIQUE INDEX "OAuthClient_client_id_key" ON "OAuthClient"("client_id");

-- CreateIndex
CREATE INDEX "OAuthGrant_user_id_idx" ON "OAuthGrant"("user_id");

-- CreateIndex
CREATE INDEX "OAuthGrant_client_id_idx" ON "OAuthGrant"("client_id");

-- CreateIndex
CREATE INDEX "OAuthPendingRequest_expires_at_idx" ON "OAuthPendingRequest"("expires_at");

-- CreateIndex
CREATE INDEX "OAuthAuthorizationCode_grant_id_idx" ON "OAuthAuthorizationCode"("grant_id");

-- CreateIndex
CREATE INDEX "OAuthAuthorizationCode_expires_at_idx" ON "OAuthAuthorizationCode"("expires_at");

-- CreateIndex
CREATE INDEX "OAuthToken_grant_id_idx" ON "OAuthToken"("grant_id");

-- CreateIndex
CREATE INDEX "OAuthToken_expires_at_idx" ON "OAuthToken"("expires_at");

-- CreateIndex
CREATE INDEX "OAuthRateLimit_expires_at_idx" ON "OAuthRateLimit"("expires_at");

