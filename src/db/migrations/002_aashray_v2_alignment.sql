-- Aashray Rental Marketplace v2 Alignment Migration (MySQL 8.0 compatible)

DROP PROCEDURE IF EXISTS aashray_add_column;
CREATE PROCEDURE aashray_add_column(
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

ALTER TABLE users
  MODIFY COLUMN role ENUM('tenant', 'owner', 'both', 'admin') NOT NULL DEFAULT 'tenant';

CALL aashray_add_column('users', 'email_verified_at', 'DATETIME NULL AFTER is_email_verified');
CALL aashray_add_column('users', 'phone_verified_at', 'DATETIME NULL AFTER is_phone_verified');
CALL aashray_add_column('users', 'account_status', "ENUM('active', 'suspended', 'deactivated') NOT NULL DEFAULT 'active' AFTER is_active");
CALL aashray_add_column('users', 'terms_accepted_at', 'DATETIME NULL AFTER account_status');

CREATE TABLE IF NOT EXISTS user_profiles (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL UNIQUE,
  profile_image VARCHAR(500) NULL,
  bio TEXT NULL,
  preferred_city VARCHAR(80) NULL,
  preferred_locality VARCHAR(120) NULL,
  preferred_budget_min DECIMAL(12,2) NULL,
  preferred_budget_max DECIMAL(12,2) NULL,
  preferred_bhk VARCHAR(30) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_profile_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash VARCHAR(255) NOT NULL,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  user_agent VARCHAR(255) NULL,
  ip_address VARCHAR(45) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_rt_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_rt_hash (token_hash),
  INDEX idx_rt_user (user_id, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS supported_cities (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  slug VARCHAR(90) NOT NULL UNIQUE,
  state VARCHAR(80) NOT NULL DEFAULT 'Uttar Pradesh',
  country VARCHAR(80) NOT NULL DEFAULT 'India',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  display_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS supported_localities (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  city_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  slug VARCHAR(130) NOT NULL,
  area_type ENUM('Sector', 'Locality') NOT NULL DEFAULT 'Locality',
  is_popular TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  display_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_city_locality (city_id, slug),
  CONSTRAINT fk_loc_city FOREIGN KEY (city_id) REFERENCES supported_cities(id) ON DELETE CASCADE,
  INDEX idx_loc_active (city_id, is_active, is_popular)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE properties
  MODIFY COLUMN bhk_type ENUM('1 RK', '1 BHK', '2 BHK', '3 BHK', '4+ BHK', 'Studio', 'Private Room', 'Shared Room', 'N/A', '1RK', '1BHK', '2BHK', '3BHK', '4BHK+', 'PG/Shared') NOT NULL DEFAULT '2 BHK',
  MODIFY COLUMN furnishing ENUM('Furnished', 'Semi-Furnished', 'Unfurnished', 'Fully Furnished') NOT NULL DEFAULT 'Semi-Furnished',
  MODIFY COLUMN preferred_tenant ENUM('Any', 'Family', 'Bachelors', 'Working Professionals', 'Students', 'Couples') NOT NULL DEFAULT 'Any';

CALL aashray_add_column('properties', 'sector', 'VARCHAR(120) NULL AFTER locality');
CALL aashray_add_column('properties', 'balconies', 'TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER bathrooms');
CALL aashray_add_column('properties', 'min_rental_duration', 'VARCHAR(60) NULL AFTER available_from');
CALL aashray_add_column('properties', 'pets_policy', "ENUM('Allowed', 'Not Allowed', 'Negotiable') NOT NULL DEFAULT 'Negotiable' AFTER house_rules");
CALL aashray_add_column('properties', 'smoking_policy', "ENUM('Allowed', 'Not Allowed', 'Balcony Only') NOT NULL DEFAULT 'Not Allowed' AFTER pets_policy");
CALL aashray_add_column('properties', 'food_preference', 'VARCHAR(80) NULL AFTER smoking_policy');
CALL aashray_add_column('properties', 'owner_type', "ENUM('Owner', 'Authorised Representative', 'Broker') NOT NULL DEFAULT 'Owner' AFTER food_preference");
CALL aashray_add_column('properties', 'contact_preference', "ENUM('In-App Enquiry & Chat', 'Phone & In-App', 'Email & In-App') NOT NULL DEFAULT 'In-App Enquiry & Chat' AFTER owner_type");
CALL aashray_add_column('properties', 'publish_permission', 'TINYINT(1) NOT NULL DEFAULT 1 AFTER contact_preference');
CALL aashray_add_column('properties', 'status', "ENUM('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CORRECTION_REQUIRED', 'INACTIVE', 'RENTED') NOT NULL DEFAULT 'PENDING_REVIEW' AFTER approval_status");
CALL aashray_add_column('properties', 'contact_verified', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER is_verified');
CALL aashray_add_column('properties', 'evidence_checked', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER contact_verified');
CALL aashray_add_column('properties', 'availability_confirmed', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER evidence_checked');
CALL aashray_add_column('properties', 'availability_confirmed_at', 'DATETIME NULL AFTER last_confirmed_at');

CREATE TABLE IF NOT EXISTS property_amenities (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  property_id BIGINT UNSIGNED NOT NULL,
  amenity_name VARCHAR(80) NOT NULL,
  UNIQUE KEY uq_prop_amenity (property_id, amenity_name),
  CONSTRAINT fk_pa_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  INDEX idx_pa_name (amenity_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS property_verifications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  property_id BIGINT UNSIGNED NOT NULL,
  verification_type ENUM('Contact Verified', 'Property Evidence Checked', 'Availability Confirmed') NOT NULL,
  status ENUM('pending', 'verified', 'rejected') NOT NULL DEFAULT 'pending',
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pv_type (property_id, verification_type),
  CONSTRAINT fk_pv_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_pv_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS property_reports (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  property_id BIGINT UNSIGNED NOT NULL,
  reporter_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('open', 'investigating', 'resolved', 'dismissed') NOT NULL DEFAULT 'open',
  admin_notes TEXT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pr_prop FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_pr_reporter FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_pr_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_pr_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE enquiries
  MODIFY COLUMN status VARCHAR(40) NOT NULL DEFAULT 'New';

UPDATE enquiries SET status = 'New' WHERE status = 'open';
UPDATE enquiries SET status = 'Contacted' WHERE status = 'replied';
UPDATE enquiries SET status = 'Closed' WHERE status = 'closed';

ALTER TABLE enquiries
  MODIFY COLUMN status ENUM('New', 'Contacted', 'Visit Scheduled', 'Visit Completed', 'Rented', 'Rejected', 'Closed') NOT NULL DEFAULT 'New';

CALL aashray_add_column('enquiries', 'visit_requested', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER occupants_count');
CALL aashray_add_column('enquiries', 'preferred_visit_date', 'DATE NULL AFTER visit_requested');
CALL aashray_add_column('enquiries', 'preferred_visit_slot', 'VARCHAR(60) NULL AFTER preferred_visit_date');

DROP PROCEDURE IF EXISTS aashray_add_column;
