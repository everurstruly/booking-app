-- Made-up sample content for the demo.
insert into public.settings (business_name) values ('Sample Studio');

insert into public.services (name, description, duration_minutes, break_after_minutes, price_cents) values
  ('Intro call', 'A short call to talk through what you need.', 30, 15, 2500),
  ('Full session', 'A one-hour working session.', 60, 15, 6000);

insert into public.availability_rules (weekday, start_time, end_time)
select weekday, '09:00', '17:00' from generate_series(1, 5) as weekday;

insert into public.page_content (section, title, body) values
  ('home', 'Book a time', 'Choose a service and pick a time that suits you.');
