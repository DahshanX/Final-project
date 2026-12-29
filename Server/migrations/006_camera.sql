-- Pictures from the ESP32-CAM: one every 2 seconds. Old ones are deleted by camera.js.
CREATE TABLE camera_frames (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  picture bytea NOT NULL
);
ALTER TABLE camera_frames ALTER COLUMN picture SET STORAGE EXTERNAL;   -- a JPEG can't be made smaller
CREATE INDEX camera_frames_ts ON camera_frames (ts);
