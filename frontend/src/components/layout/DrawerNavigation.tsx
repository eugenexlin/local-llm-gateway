import React, { useState, useEffect } from "react";
import {
  Box,
  Drawer,
  Divider,
  Typography,
  Avatar,
  useMediaQuery,
  useTheme,
  Tooltip,
  IconButton,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
} from "@mui/material";
import KeyIcon from "@mui/icons-material/Key";
import BarChartIcon from "@mui/icons-material/BarChart";
import MonitorHeartIcon from "@mui/icons-material/MonitorHeart";
import MemoryIcon from "@mui/icons-material/Memory";
import ScienceIcon from "@mui/icons-material/Science";
import PolylineIcon from "@mui/icons-material/Polyline";
import ChatIcon from "@mui/icons-material/Chat";
import CollectionsIcon from "@mui/icons-material/Collections";
import MenuIcon from "@mui/icons-material/Menu";
import LogoutIcon from "@mui/icons-material/Logout";
import SettingsIcon from "@mui/icons-material/Settings";
import TuneIcon from "@mui/icons-material/Tune";
import KeyboardArrowLeftIcon from "@mui/icons-material/KeyboardArrowLeft";
import { useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { getItem, setItem } from "../../utils/storage";
import ConversationList from "../chat/ConversationSidebar";
import SettingsDialog from "./SettingsDialog";
import {
  sharedFabStyle,
  sharedGlassStyle,
  sidebarItemBase,
  sidebarIconContainer,
  sharedFrostGlassStyle,
} from "../../utils/styles";

const drawerWidth = 300;
const collapsedWidth = 56; // 40 + 8 + 8

interface DrawerNavigationProps {
  onMarginChange: (margin: string) => void;
}

const DrawerNavigation: React.FC<DrawerNavigationProps> = ({
  onMarginChange,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const isMedium = useMediaQuery(theme.breakpoints.between("sm", "md"));
  const { user, logout } = useAuth();
  const userId = user?.id ?? null;

  const ui = theme.custom.ui;

  const [collapsed, setCollapsed] = useState(() => {
    try {
      if (userId) {
        const stored = getItem(userId, "drawer-collapsed");
        if (stored !== null) return stored === "true";
      }
    } catch {
      // ignore
    }
    return false;
  });

  useEffect(() => {
    if (isMedium) {
      setCollapsed(true);
    }
  }, [isMedium]);

  useEffect(() => {
    let margin = "0px";
    if (isMobile) {
      // no margin
    } else if (isMedium) {
      margin = `${collapsedWidth}px`;
    } else {
      margin = collapsed ? `${collapsedWidth}px` : `${drawerWidth}px`;
    }
    onMarginChange(margin);
  }, [collapsed, isMobile, isMedium, onMarginChange]);

  useEffect(() => {
    if (userId) {
      setItem(userId, "drawer-collapsed", String(collapsed));
    }
  }, [collapsed, userId]);

  const handleCollapsedToggle = () => {
    setCollapsed(!collapsed);
  };

  const handleOpenIfCollapsed = () => {
    if (collapsed) {
      setCollapsed(false);
    }
  };

  const [advancedAnchor, setAdvancedAnchor] = useState<HTMLElement | null>(
    null,
  );
  const [accountAnchor, setAccountAnchor] = useState<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const closeMenus = () => {
    setAdvancedAnchor(null);
    setAccountAnchor(null);
  };

  const handleNavigate = (path: string) => {
    closeMenus();
    if (isMobile || isMedium) {
      setCollapsed(true);
    }
    setTimeout(() => {
      navigate(path);
    }, 1);
  };

  const handleSettings = () => {
    setAccountAnchor(null);
    setSettingsOpen(true);
  };

  const handleLogout = () => {
    closeMenus();
    logout();
    navigate("/login");
  };

  const menuItems = [
    { text: "Chat", icon: <ChatIcon />, path: "/chat" },
    { text: "Gallery", icon: <CollectionsIcon />, path: "/gallery" },
  ];

  const advancedGroups = [
    {
      label: "Tools",
      items: [
        { text: "Models", icon: <PolylineIcon />, path: "/models" },
        { text: "ARA Studio", icon: <ScienceIcon />, path: "/ara-studio" },
      ],
    },
    {
      label: "Monitoring",
      items: [
        { text: "Usage", icon: <BarChartIcon />, path: "/usage" },
        {
          text: "Server Health",
          icon: <MonitorHeartIcon />,
          path: "/server-stats",
        },
        {
          text: "Flex Telemetry",
          icon: <MemoryIcon />,
          path: "/flex-telemetry",
        },
      ],
    },
  ];

  const isAdvancedActive = advancedGroups.some((group) =>
    group.items.some((item) => location.pathname === item.path),
  );

  const showLabels = !collapsed || isMobile;

  const drawerContent = (
    <Box
      sx={{
        width: "100%",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        height: "100%",
      }}
    >
      {/* Header - fixed top */}
      <Box
        id="drawer-header"
        sx={{
          p: 1,
          display: "flex",
          alignContent: "center",
          flexShrink: 0,
        }}
      >
        <Box sx={{ pr: "8px" }}>
          <img
            src="/favicon.svg"
            alt="LLM Gateway"
            style={{ width: "40px", height: "40px", display: "block" }}
          />
        </Box>
        {showLabels && (
          <Typography
            variant="h6"
            noWrap
            sx={{ whiteSpace: "nowrap", height: "40px", lineHeight: "40px" }}
          >
            LLM Gateway
          </Typography>
        )}
      </Box>
      <Divider />
      {/* Middle section - scrollable */}
      <Box
        sx={{
          flex: 1,
          overflow: "auto",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
        }}
      >
        {menuItems.map((item, i) => {
          const isActive =
            location.pathname === item.path ||
            location.pathname.startsWith(`${item.path}/`);
          return (
            <Box
              key={i + " " + item.text}
              onClick={(e) => {
                e.stopPropagation();
                handleNavigate(item.path);
              }}
              sx={{
                ...sidebarItemBase,
                backgroundColor: isActive ? ui.activeBg : "transparent",
                "&:hover": { backgroundColor: ui.hoverBg },
              }}
            >
              <Box
                sx={{
                  ...sidebarIconContainer,
                  color: isActive ? ui.activeColor : "inherit",
                }}
              >
                {item.icon}
              </Box>
              {showLabels && (
                <Typography
                  sx={{
                    whiteSpace: "nowrap",
                    fontSize: "0.875rem",
                  }}
                >
                  {item.text}
                </Typography>
              )}
            </Box>
          );
        })}
        <Divider />
        {/* Conversation list - only show when drawer is expanded */}
        {showLabels && (
          <ConversationList
            onSuggestClose={() => {
              if (isMobile || isMedium) {
                setCollapsed(true);
              }
            }}
            highlightActive={location.pathname === "/chat"}
            onConversationSelect={(_convId) => {
              setTimeout(() => {
                navigate("/chat");
              }, 1);
            }}
            onNewConversation={() => {
              if (location.pathname !== "/chat") {
                navigate("/chat");
              }
            }}
          />
        )}
      </Box>
      {/* Footer - fixed bottom */}
      <Box sx={{ flexShrink: 0 }}>
        <Divider />
        <Box
          onClick={(e) => {
            e.stopPropagation();
            setAdvancedAnchor(e.currentTarget);
          }}
          sx={{
            ...sidebarItemBase,
            backgroundColor: isAdvancedActive ? ui.activeBg : "transparent",
            "&:hover": { backgroundColor: ui.hoverBg },
          }}
        >
          <Box
            sx={{
              ...sidebarIconContainer,
              color: isAdvancedActive ? ui.activeColor : "inherit",
            }}
          >
            <TuneIcon />
          </Box>
          {showLabels && (
            <Typography sx={{ whiteSpace: "nowrap", fontSize: "0.875rem" }}>
              Advanced
            </Typography>
          )}
        </Box>
        <Divider />
        <Box
          role="button"
          tabIndex={0}
          aria-label="Account menu"
          onClick={(e) => {
            e.stopPropagation();
            setAccountAnchor(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setAccountAnchor(e.currentTarget);
            }
          }}
          sx={{
            p: 1,
            display: "flex",
            alignItems: "center",
            gap: 1,
            cursor: "pointer",
            borderRadius: 1,
            "&:hover": { backgroundColor: ui.hoverBg },
          }}
        >
          <Avatar sx={{ width: 40, height: 40, bgcolor: "primary.main" }}>
            {user?.name?.charAt(0).toUpperCase()}
          </Avatar>
          {showLabels && (
            <Box>
              <Typography
                variant="body2"
                sx={{
                  fontWeight: 500,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  height: "20px",
                  lineHeight: "20px",
                }}
              >
                {user?.name}
              </Typography>
              {user?.email && (
                <Typography
                  variant="caption"
                  sx={{
                    color: "text.secondary",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    display: "block",
                    height: "20px",
                    lineHeight: "20px",
                  }}
                >
                  {user.email}
                </Typography>
              )}
            </Box>
          )}
        </Box>
      </Box>
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </Box>
  );

  const collapseToggleButton = (
    <Box
      sx={{
        ...sharedFabStyle,
        ...sharedGlassStyle,
        background: "transparent",
        position: "absolute",
        top: 8,
        right: 8,
        width: 36,
        height: 36,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        borderRadius: "50%",
        zIndex: 1,
        pointerEvents: collapsed ? "none" : undefined,
        opacity: collapsed ? 0 : 1,
        transition: "opacity 0.2s ease",
        "&:hover": { bgcolor: "action.hover" },
      }}
      onClick={() => {
        handleCollapsedToggle();
      }}
    >
      <KeyboardArrowLeftIcon fontSize="small" />
    </Box>
  );

  let result = <></>;

  if (isMobile) {
    result = (
      <>
        <Drawer
          variant="temporary"
          open={!collapsed}
          onClose={handleCollapsedToggle}
          ModalProps={{ keepMounted: true }}
          sx={{
            width: drawerWidth,
            transition: "width 0.3s ease",
            display: { xs: "block", sm: "none" },
          }}
          slotProps={{
            paper: {
              sx: {
                width: "100%",
                position: "absolute",
              },
            },
          }}
          id="temporary-drawer"
        >
          {drawerContent}
          {collapseToggleButton}
        </Drawer>
        <Box
          sx={{
            ...sharedFabStyle,
            ...sharedGlassStyle,
            borderRadius: "50%",
            top: 8,
            left: 8,
          }}
        >
          <Tooltip title="Navigation">
            <IconButton
              sx={{ width: 40, height: 40 }}
              onClick={handleCollapsedToggle}
            >
              <MenuIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </>
    );
  } else if (isMedium) {
    result = (
      <>
        <Drawer
          variant="temporary"
          open={!collapsed}
          onClose={() => {
            handleCollapsedToggle();
          }}
          ModalProps={{ keepMounted: true }}
          sx={{
            width: drawerWidth,
          }}
          slotProps={{
            paper: {
              sx: {
                width: "100%",
                position: "absolute",
              },
            },
          }}
        >
          {drawerContent}
          {collapseToggleButton}
        </Drawer>
        <Drawer
          variant={"persistent"}
          open={true}
          ModalProps={{ keepMounted: true }}
          onClick={handleOpenIfCollapsed}
          sx={{
            position: "relative",
            width: collapsedWidth,
          }}
          slotProps={{
            paper: {
              sx: {
                width: "100%",
                position: "absolute",
              },
            },
          }}
        >
          {drawerContent}
        </Drawer>
      </>
    );
  } else {
    result = (
      <Drawer
        variant="permanent"
        sx={{
          flexShrink: 0,
          position: "relative",
          width: collapsed ? collapsedWidth : drawerWidth,
          transition: "width 0.2s ease",
          "& .MuiDrawer-paper": {
            width: "100%",
            boxSizing: "border-box",
            borderRight: collapsed ? "none" : "1px solid #e0e0e0",
            height: "100%",
            overflowX: "hidden",
          },
          "@media (max-width:599px)": {
            display: "none",
          },
        }}
        slotProps={{
          paper: {
            sx: {
              width: "100%",
              position: "absolute",
            },
          },
        }}
        onClick={handleOpenIfCollapsed}
        open
        id="permanent-drawer"
      >
        {drawerContent}
        {collapseToggleButton}
      </Drawer>
    );
  }

  return (
    <>
      <Box sx={{ display: "flex", flex: 1 }} id="dashboard-content-wrapper">
        {result}
      </Box>
      <Menu
        anchorEl={advancedAnchor}
        open={Boolean(advancedAnchor)}
        onClose={() => setAdvancedAnchor(null)}
        slotProps={{ paper: { sx: { minWidth: 240 } } }}
      >
        {advancedGroups.map((group, groupIndex) => (
          <React.Fragment key={group.label}>
            {groupIndex > 0 && <Divider />}
            <MenuItem
              disabled
              sx={{
                minHeight: 32,
                opacity: 1,
                cursor: "default",
                "&.Mui-disabled": { opacity: 1 },
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: 0.5,
                }}
              >
                {group.label}
              </Typography>
            </MenuItem>
            {group.items.map((item) => (
              <MenuItem key={item.text} onClick={() => handleNavigate(item.path)}>
                <ListItemIcon>{item.icon}</ListItemIcon>
                <ListItemText>{item.text}</ListItemText>
              </MenuItem>
            ))}
          </React.Fragment>
        ))}
      </Menu>
      <Menu
        anchorEl={accountAnchor}
        open={Boolean(accountAnchor)}
        onClose={() => setAccountAnchor(null)}
        slotProps={{ paper: { sx: { minWidth: 200 } } }}
      >
        <MenuItem onClick={handleSettings}>
          <ListItemIcon>
            <SettingsIcon />
          </ListItemIcon>
          <ListItemText>Settings</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => handleNavigate("/api-keys")}>
          <ListItemIcon>
            <KeyIcon />
          </ListItemIcon>
          <ListItemText>API Keys</ListItemText>
        </MenuItem>
        <Divider />
        <MenuItem onClick={handleLogout}>
          <ListItemIcon>
            <LogoutIcon />
          </ListItemIcon>
          <ListItemText>Log out</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
};

export default DrawerNavigation;
