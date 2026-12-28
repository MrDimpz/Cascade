-- The Missing Piece — Grand Cascade Marble Run (Hostinger MySQL Schema)
-- 100% compatible with MP-WebApp's existing Hostinger database (MySQL 8.0+ / MariaDB 10.4+)
-- Import via Hostinger hPanel -> Databases -> Management -> phpMyAdmin -> Import.
-- Non-destructive: preserves all existing MP-WebApp tables (`users`, `user_progress`,
-- `registered_users`, `interactive_viewer_credits`, `leaderboard`) and adds standalone
-- password auth linkage (`marble_auth_accounts`) keyed by the shared `user_id`.

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS `users` (
  `user_id` VARCHAR(128) NOT NULL,
  `display_name` VARCHAR(60) NOT NULL DEFAULT 'Player',
  `linked_tiktok_handle` VARCHAR(40) NOT NULL DEFAULT '',
  `avatar_url` VARCHAR(512) NOT NULL DEFAULT '',
  `preferred_language` VARCHAR(8) NOT NULL DEFAULT 'en',
  `dark_mode` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`user_id`),
  KEY `idx_users_updated_at` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `registered_users` (
  `user_id` VARCHAR(128) NOT NULL,
  `display_name` VARCHAR(60) NOT NULL DEFAULT 'Player',
  `tiktok_connected` TINYINT(1) NOT NULL DEFAULT 0,
  `linked_tiktok_handle` VARCHAR(40) NOT NULL DEFAULT '',
  `avatar_url` VARCHAR(512) NOT NULL DEFAULT '',
  `auth_provider` VARCHAR(16) NOT NULL DEFAULT 'email',
  `short_fuse_loadout_json` TEXT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`user_id`),
  KEY `idx_registered_users_updated_at` (`updated_at`),
  KEY `idx_registered_users_tiktok` (`linked_tiktok_handle`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_progress` (
  `user_id` VARCHAR(128) NOT NULL,
  `bucket_id` VARCHAR(40) NOT NULL,
  `payload_json` LONGTEXT NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`user_id`, `bucket_id`),
  KEY `idx_user_progress_updated_at` (`updated_at`),
  CONSTRAINT `fk_user_progress_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `interactive_viewer_credits` (
  `tiktok_handle` VARCHAR(40) NOT NULL,
  `total_points` INT NOT NULL DEFAULT 0,
  `games_json` LONGTEXT NOT NULL,
  `earned_fuse_coins` INT NOT NULL DEFAULT 0,
  `claimed_fuse_coins` INT NOT NULL DEFAULT 0,
  `claimed_by_uid` VARCHAR(128) NULL,
  `recent_events_json` LONGTEXT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`tiktok_handle`),
  KEY `idx_viewer_credits_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `leaderboard` (
  `entry_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `display_name` VARCHAR(60) NOT NULL DEFAULT 'Player',
  `game_id` VARCHAR(32) NOT NULL,
  `puzzle_id` VARCHAR(64) NOT NULL,
  `puzzle_title` VARCHAR(100) NOT NULL,
  `score` INT NOT NULL DEFAULT 0,
  `metric_label` VARCHAR(60) NOT NULL,
  `sub_metric_label` VARCHAR(80) NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`entry_id`),
  KEY `idx_leaderboard_game_score` (`game_id`, `score` DESC),
  KEY `idx_leaderboard_score` (`score` DESC),
  KEY `idx_leaderboard_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `marble_auth_accounts` (
  `user_id` VARCHAR(128) NOT NULL,
  `username` VARCHAR(80) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uq_marble_auth_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
