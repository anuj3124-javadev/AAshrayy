-- Aashray Six-Month Marketplace Product Upgrade Migration (MySQL 8.0)

DROP PROCEDURE IF EXISTS aashray_add_col_v4;
CREATE PROCEDURE aashray_add_col_v4(
  IN tbl VARCHAR(64),
  IN col VARCHAR(64),
  IN col_def TEXT
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = tbl AND COLUMN_NAME = col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', tbl, '` ADD COLUMN `', col, '` ', col_def);
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
  END IF;
END;

-- 1. Property Rental Clarity, 4-label verification, and Pause/Freshness support
ALTER TABLE properties
  MODIFY COLUMN status ENUM('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CORRECTION_REQUIRED', 'PAUSED', 'INACTIVE', 'RENTED') NOT NULL DEFAULT 'PENDING_REVIEW',
  MODIFY COLUMN freshness_status ENUM('fresh', 'reminder_7', 'reminder_14', 'reminder_sent', 'stale') NOT NULL DEFAULT 'fresh';

CALL aashray_add_col_v4('properties', 'brokerage_charges', 'DECIMAL(10,2) NULL AFTER security_deposit');
CALL aashray_add_col_v4('properties', 'electricity_arrangement', "VARCHAR(120) NULL DEFAULT 'Metered (As per actuals)' AFTER maintenance_amount");
CALL aashray_add_col_v4('properties', 'water_charges', "VARCHAR(120) NULL DEFAULT 'Included / As per society' AFTER electricity_arrangement");
CALL aashray_add_col_v4('properties', 'additional_upfront_charges', 'JSON NULL AFTER water_charges');
CALL aashray_add_col_v4('properties', 'owner_identity_checked', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER contact_verified');
CALL aashray_add_col_v4('properties', 'unique_views_count', 'INT UNSIGNED NOT NULL DEFAULT 0 AFTER views_count');

-- Expand property_verifications to support all 4 separate labels + expiry date
ALTER TABLE property_verifications
  MODIFY COLUMN verification_type ENUM('Contact Verified', 'Owner Identity Checked', 'Property Evidence Checked', 'Availability Confirmed') NOT NULL;
CALL aashray_add_col_v4('property_verifications', 'expires_at', 'DATETIME NULL AFTER reviewed_at');

-- 2. Unique Property Views & Recently Viewed
CREATE TABLE IF NOT EXISTS property_views (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  property_id BIGINT UNSIGNED NOT NULL,
  viewer_user_id BIGINT UNSIGNED NULL,
  viewer_fingerprint VARCHAR(128) NULL,
  view_date DATE NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_prop_user_day (property_id, viewer_user_id, view_date),
  UNIQUE KEY uq_prop_fp_day (property_id, viewer_fingerprint, view_date),
  CONSTRAINT fk_pv_view_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_pv_view_user FOREIGN KEY (viewer_user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pv_prop (property_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS recently_viewed_properties (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  property_id BIGINT UNSIGNED NOT NULL,
  viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rv_user_prop (user_id, property_id),
  CONSTRAINT fk_rv_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_rv_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  INDEX idx_rv_user_time (user_id, viewed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Saved Searches
CREATE TABLE IF NOT EXISTS saved_searches (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  city VARCHAR(80) NULL,
  locality VARCHAR(120) NULL,
  category VARCHAR(90) NULL,
  bhk VARCHAR(80) NULL,
  min_rent DECIMAL(12,2) NULL,
  max_rent DECIMAL(12,2) NULL,
  furnishing VARCHAR(40) NULL,
  notify_matches TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ss_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_ss_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Enquiry Statuses (including Negotiation & Withdrawn) & Visit Reschedule Enhancements
ALTER TABLE enquiries
  MODIFY COLUMN status ENUM('New', 'Contacted', 'Visit Scheduled', 'Visit Completed', 'Negotiation', 'Rented', 'Rejected', 'Closed', 'Withdrawn') NOT NULL DEFAULT 'New';

ALTER TABLE property_visits
  MODIFY COLUMN status ENUM('requested', 'approved', 'rescheduled', 'rejected', 'completed', 'cancelled') NOT NULL DEFAULT 'requested';
CALL aashray_add_col_v4('property_visits', 'proposed_visit_date', 'DATE NULL AFTER owner_note');
CALL aashray_add_col_v4('property_visits', 'proposed_visit_slot', 'VARCHAR(50) NULL AFTER proposed_visit_date');
CALL aashray_add_col_v4('property_visits', 'reschedule_requested_by', "ENUM('tenant', 'owner') NULL AFTER proposed_visit_slot");

-- 5. Freshness Confirmation Events Log
CREATE TABLE IF NOT EXISTS property_freshness_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  property_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NULL,
  event_type ENUM('published', 'reminder_7', 'reminder_14', 'marked_stale', 'confirmed_available', 'marked_rented', 'reactivated', 'paused') NOT NULL,
  notes VARCHAR(300) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pfe_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_pfe_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pfe_prop (property_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. User Blocking & Upgraded Moderation Report Statuses
CREATE TABLE IF NOT EXISTS user_blocks (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  blocker_id BIGINT UNSIGNED NOT NULL,
  blocked_user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_block (blocker_id, blocked_user_id),
  CONSTRAINT fk_ub_blocker FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_ub_blocked FOREIGN KEY (blocked_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE property_reports
  MODIFY COLUMN status VARCHAR(40) NOT NULL DEFAULT 'Open';
UPDATE property_reports SET status = 'Open' WHERE status = 'open';
UPDATE property_reports SET status = 'Under Review' WHERE status = 'investigating';
UPDATE property_reports SET status = 'Resolved' WHERE status = 'resolved';
UPDATE property_reports SET status = 'Rejected Report' WHERE status = 'dismissed';
ALTER TABLE property_reports
  MODIFY COLUMN status ENUM('Open', 'Under Review', 'Action Taken', 'Rejected Report', 'Resolved') NOT NULL DEFAULT 'Open';

-- 7. Owner Acquisition CRM (Founder/Admin Leads)
CREATE TABLE IF NOT EXISTS owner_leads (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner_name VARCHAR(120) NOT NULL,
  phone VARCHAR(25) NOT NULL,
  email VARCHAR(160) NULL,
  city VARCHAR(80) NOT NULL,
  locality VARCHAR(120) NULL,
  property_type VARCHAR(80) NULL,
  properties_count INT UNSIGNED NOT NULL DEFAULT 1,
  source ENUM('Field Visit', 'Referral', 'WhatsApp', 'Social Media', 'Website', 'PG Operator', 'Property Manager', 'Other') NOT NULL DEFAULT 'Website',
  follow_up_date DATE NULL,
  notes TEXT NULL,
  status ENUM('New Lead', 'Contacted', 'Interested', 'Onboarding', 'Listing Submitted', 'Published', 'Follow-up', 'Not Interested') NOT NULL DEFAULT 'New Lead',
  assigned_admin_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ol_admin FOREIGN KEY (assigned_admin_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_ol_status_city (status, city),
  INDEX idx_ol_followup (follow_up_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Support Tickets & Resolution History
CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NULL,
  requester_name VARCHAR(120) NOT NULL,
  requester_email VARCHAR(160) NOT NULL,
  requester_phone VARCHAR(25) NULL,
  category ENUM('Account issue', 'Listing issue', 'Enquiry issue', 'Visit issue', 'Suspicious listing', 'Safety complaint', 'General feedback') NOT NULL DEFAULT 'General feedback',
  subject VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('Open', 'In Progress', 'Waiting for User', 'Resolved', 'Closed') NOT NULL DEFAULT 'Open',
  assigned_admin_id BIGINT UNSIGNED NULL,
  resolution_summary TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_st_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_st_admin FOREIGN KEY (assigned_admin_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_st_status (status, category, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS support_ticket_updates (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NULL,
  actor_role VARCHAR(30) NOT NULL DEFAULT 'user',
  message TEXT NOT NULL,
  status_snapshot VARCHAR(40) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_stu_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_stu_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Privacy-Conscious Marketplace Analytics Events
CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  event_type ENUM('property_view', 'search', 'search_click', 'favorite', 'enquiry_created', 'enquiry_replied', 'visit_requested', 'visit_completed', 'rental_confirmed') NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  property_id BIGINT UNSIGNED NULL,
  city VARCHAR(80) NULL,
  locality VARCHAR(120) NULL,
  category_slug VARCHAR(90) NULL,
  rent_amount DECIMAL(12,2) NULL,
  metadata_json JSON NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ae_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ae_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE SET NULL,
  INDEX idx_ae_type_time (event_type, created_at),
  INDEX idx_ae_loc (city, locality)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Mutually Confirmed Rental Outcomes
CREATE TABLE IF NOT EXISTS rental_outcomes (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id BIGINT UNSIGNED NOT NULL UNIQUE,
  property_id BIGINT UNSIGNED NOT NULL,
  tenant_id BIGINT UNSIGNED NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  tenant_confirmed TINYINT(1) NOT NULL DEFAULT 0,
  tenant_confirmed_at DATETIME NULL,
  tenant_note VARCHAR(300) NULL,
  owner_confirmed TINYINT(1) NOT NULL DEFAULT 0,
  owner_confirmed_at DATETIME NULL,
  owner_note VARCHAR(300) NULL,
  outcome_status ENUM('tenant_reported', 'owner_reported', 'mutually_confirmed') NOT NULL,
  move_in_date DATE NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ro_enq FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_ro_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_ro_tenant FOREIGN KEY (tenant_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_ro_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_ro_status (outcome_status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Private Customer Product Feedback
CREATE TABLE IF NOT EXISTS product_feedback (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NULL,
  user_role VARCHAR(30) NULL,
  category ENUM('Property search experience', 'Listing quality', 'Owner communication', 'Visit experience', 'Website usability', 'Missing features') NOT NULL,
  rating TINYINT UNSIGNED NULL,
  message TEXT NOT NULL,
  status ENUM('new', 'reviewed', 'planned', 'archived') NOT NULL DEFAULT 'new',
  admin_notes VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pf_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pf_cat_status (category, status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP PROCEDURE IF EXISTS aashray_add_col_v4;
