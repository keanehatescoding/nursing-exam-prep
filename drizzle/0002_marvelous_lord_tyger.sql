ALTER TABLE "attempt_answers" ADD CONSTRAINT "attempt_answers_seconds_spent_nonnegative" CHECK ("attempt_answers"."seconds_spent" >= 0);--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_total_questions_positive" CHECK ("attempts"."total_questions" > 0);--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_correct_count_range" CHECK ("attempts"."correct_count" BETWEEN 0 AND "attempts"."total_questions");--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_time_limit_positive" CHECK ("attempts"."time_limit_seconds" > 0);--> statement-breakpoint
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_timed_mock_has_limit" CHECK ("attempts"."mode" <> 'timed_mock' OR "attempts"."time_limit_seconds" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_weight_bps_range" CHECK ("subjects"."weight_bps" BETWEEN 0 AND 10000);--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_price_kes_nonnegative" CHECK ("subscriptions"."price_kes" >= 0);