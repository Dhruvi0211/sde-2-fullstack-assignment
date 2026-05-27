INSERT INTO users (email, password_hash) VALUES
  ('alice@test.com', '$2b$10$JUMNMtsHFaOkyBwHrC5U9OsK5.FqJvstwjuB65OOxkys8jDLbsVMW'),
  ('bob@test.com', '$2b$10$JUMNMtsHFaOkyBwHrC5U9OsK5.FqJvstwjuB65OOxkys8jDLbsVMW');

INSERT INTO mailboxes (user_id, email, daily_limit, hourly_limit) VALUES
  (1, 'alice+1@test.com', 100, 10),
  (1, 'alice+2@test.com', 50, 5),
  (1, 'alice+3@test.com', 20, 2),
  (2, 'bob@test.com', 100, 20);

INSERT INTO sequences (user_id, name, status) VALUES
  (1, 'Welcome Sequence', 'active'),
  (1, 'Paused Sequence', 'paused'),
  (2, 'Bob Sequence', 'draft');

INSERT INTO sequence_steps (sequence_id, step_order, delay_days, subject, body) VALUES
  (1, 1, 0, 'Welcome', 'Hi {{name}}, welcome to our list.'),
  (1, 2, 1, 'Check In', 'Just checking in after a day.'),
  (1, 3, 2, 'Final Touch', 'Last note before I close your file.'),
  (2, 1, 0, 'Paused Start', 'This sequence is paused.'),
  (2, 2, 1, 'Paused Follow-up', 'Following up after pause.');

INSERT INTO prospects (sequence_id, email, name, status) VALUES
  (1, 'prospect1@test.com', 'Prospect One', 'active'),
  (1, 'prospect2@test.com', 'Prospect Two', 'active'),
  (2, 'prospect3@test.com', 'Prospect Three', 'active');

INSERT INTO scheduled_emails (sequence_id, step_id, prospect_id, mailbox_id, scheduled_at, status, attempts) VALUES
  (1, 1, 1, 1, NOW(), 'pending', 0),
  (1, 1, 2, 1, NOW(), 'pending', 0),
  (1, 2, 1, 1, DATE_ADD(NOW(), INTERVAL 1 DAY), 'pending', 0),
  (2, 1, 3, 1, NOW(), 'pending', 0);
