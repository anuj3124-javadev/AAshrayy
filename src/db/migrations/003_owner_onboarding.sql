-- Owner onboarding profile details for full owner registration & tenant-to-owner onboarding

CREATE TABLE IF NOT EXISTS owner_profiles (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL UNIQUE,
  owner_type ENUM('Owner', 'Authorised Representative', 'Broker') NOT NULL DEFAULT 'Owner',
  city VARCHAR(80) NOT NULL,
  locality VARCHAR(120) NULL,
  address_line VARCHAR(255) NOT NULL,
  pincode VARCHAR(15) NOT NULL,
  bio TEXT NULL,
  authority_confirmed_at DATETIME NOT NULL,
  terms_accepted_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_owner_profile_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
