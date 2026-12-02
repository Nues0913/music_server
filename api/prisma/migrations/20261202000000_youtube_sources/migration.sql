CREATE TABLE "youtube_sources" (
    "video_id" TEXT NOT NULL PRIMARY KEY,
    "song_id" TEXT NOT NULL REFERENCES "songs"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "youtube_sources_song_id_idx" ON "youtube_sources"("song_id");
