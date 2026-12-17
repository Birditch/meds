CREATE TABLE "pill_box_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pill_box_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"box_id" integer NOT NULL,
	"medication_id" integer NOT NULL,
	"from_date" date NOT NULL,
	"morning" numeric(6, 1) DEFAULT 0 NOT NULL,
	"noon" numeric(6, 1) DEFAULT 0 NOT NULL,
	"evening" numeric(6, 1) DEFAULT 0 NOT NULL,
	CONSTRAINT "pill_box_items_box_medication_from_key" UNIQUE("box_id","medication_id","from_date"),
	CONSTRAINT "pill_box_items_non_negative" CHECK ("pill_box_items"."morning" >= 0 and "pill_box_items"."noon" >= 0 and "pill_box_items"."evening" >= 0),
	CONSTRAINT "pill_box_items_half_step" CHECK (morning * 2 = trunc(morning * 2) and noon * 2 = trunc(noon * 2) and evening * 2 = trunc(evening * 2))
);
--> statement-breakpoint
CREATE TABLE "pill_boxes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pill_boxes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"prepared_on" date NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"left_out" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pill_boxes_order" CHECK ("pill_boxes"."start_date" >= "pill_boxes"."prepared_on" and "pill_boxes"."end_date" >= "pill_boxes"."start_date")
);
--> statement-breakpoint
ALTER TABLE "pill_box_items" ADD CONSTRAINT "pill_box_items_box_id_pill_boxes_id_fk" FOREIGN KEY ("box_id") REFERENCES "public"."pill_boxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pill_box_items" ADD CONSTRAINT "pill_box_items_medication_id_medications_id_fk" FOREIGN KEY ("medication_id") REFERENCES "public"."medications"("id") ON DELETE cascade ON UPDATE no action;