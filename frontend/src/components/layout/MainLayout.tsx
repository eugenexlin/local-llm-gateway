import React, { useState, useCallback } from "react";
import { Box, useMediaQuery } from "@mui/material";
import { useLocation } from "react-router-dom";
import DrawerNavigation from "./DrawerNavigation";
import AbliterateBusyBanner from "./AbliterateBusyBanner";
import theme from "../../theme";
import { DashboardMetricsProvider } from "../../context/DashboardMetricsContext";

interface MainLayoutProps {
  children: React.ReactNode;
}

const MainLayout: React.FC<MainLayoutProps> = ({ children }) => {
  const [mainMargin, setMainMargin] = useState("0px");
  const [firstRender, setFirstRender] = useState<boolean>(true);
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const location = useLocation();
  const isFullBleed =
    location.pathname.startsWith("/gallery") ||
    location.pathname.startsWith("/images");

  const handleMarginChange = useCallback((margin: string) => {
    setMainMargin(margin);
  }, []);

  if (firstRender) {
    setTimeout(() => {
      setFirstRender(false);
    }, 100);
  }
  return (
    <DashboardMetricsProvider>
      <>
      <DrawerNavigation onMarginChange={handleMarginChange} />
      <Box
        component="main"
        sx={{
          position: "fixed",
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          overflow: "auto",
          display: "flex",
          flexGrow: 1,
          p: isFullBleed ? 0 : isMobile ? 1 : 3,
          ml: mainMargin,
          transition: firstRender ? "" : "margin-left 0.2s ease",
        }}
        id="main-content"
      >
        <Box
          sx={{
            maxWidth: isFullBleed ? "none" : 1200,
            width: "100%",
            minWidth: 0,
            mx: isFullBleed ? 0 : "auto",
            display: "flex",
            flexGrow: 1,
            flexDirection: "column",
            boxSizing: "border-box",
          }}
          id="content-centered-wrapper"
        >
          {!isFullBleed && <AbliterateBusyBanner />}
          {children}
        </Box>
      </Box>
      </>
    </DashboardMetricsProvider>
  );
};

export default MainLayout;
