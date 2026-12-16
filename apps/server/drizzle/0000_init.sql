CREATE TABLE "attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"game_id" uuid NOT NULL,
	"nickname" text NOT NULL,
	"round" integer NOT NULL,
	"score" integer,
	"category" text,
	"outcome" text NOT NULL,
	"controller" text NOT NULL,
	"components" jsonb,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" uuid PRIMARY KEY NOT NULL,
	"room_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"character_id" text NOT NULL,
	"settings" jsonb NOT NULL,
	"player_count" integer NOT NULL,
	"winners" jsonb NOT NULL,
	"stats" jsonb NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attempts_game_idx" ON "attempts" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "games_room_idx" ON "games" USING btree ("room_id");