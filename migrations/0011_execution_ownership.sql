-- Durable uncertainty marker: never automatically replay an expired provider call.
ALTER TABLE jobs ADD COLUMN provider_pending boolean NOT NULL DEFAULT false;
