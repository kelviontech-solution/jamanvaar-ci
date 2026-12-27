-- KioskWelcomeVideo shipped without row-level security, unlike every other per-tenant table
-- (MenuImage, QrBranding, etc.) -- application-level restaurantId filtering was the only thing
-- keeping one restaurant's kiosk videos from a query bug exposing another's. This closes that gap
-- at the database layer, matching the existing tenant_isolation pattern everywhere else.
ALTER TABLE "KioskWelcomeVideo" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "KioskWelcomeVideo" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "KioskWelcomeVideo"
  USING (current_setting('app.is_platform_context', true) = 'true' OR "restaurantId" = current_setting('app.current_restaurant_id', true));
