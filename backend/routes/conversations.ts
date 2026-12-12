import express, { Response } from "express";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  ConversationListFilter,
  createConversation,
  deleteConversationPermanently,
  forkConversation,
  getConversation,
  importLegacyConversations,
  listConversations,
  revertConversation,
  syncConversationMessages,
  updateConversation,
} from "../utils/conversationStore";
import {
  findFlexInstanceForModel,
  purgeFlexCache,
} from "../utils/flexTelemetry";

const router = express.Router();

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

const getParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
};

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const rawFilter = getQueryString(req.query.filter);
    const filter: ConversationListFilter =
      rawFilter === "archived" || rawFilter === "all" ? rawFilter : "active";
    const q = getQueryString(req.query.q);
    const limitRaw = getQueryString(req.query.limit);
    const limit = limitRaw ? parseInt(limitRaw, 10) : undefined;

    const result = listConversations(userId, {
      filter,
      q,
      limit: limit && !isNaN(limit) ? limit : undefined,
    });
    return res.json(result);
  } catch (error) {
    console.error("Error listing conversations:", error);
    return res.status(500).json({ error: "Failed to list conversations" });
  }
});

router.post("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const { title, customTitle, model, profileId } = req.body || {};
    const created = createConversation(userId, {
      title: typeof title === "string" ? title : undefined,
      customTitle:
        typeof customTitle === "string" || customTitle === null
          ? customTitle
          : undefined,
      model: typeof model === "string" ? model : undefined,
      profileId: typeof profileId === "string" ? profileId : undefined,
    });
    return res.status(201).json(created);
  } catch (error) {
    console.error("Error creating conversation:", error);
    return res.status(500).json({ error: "Failed to create conversation" });
  }
});

router.post("/import", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const items = Array.isArray(req.body?.conversations)
      ? req.body.conversations
      : [];
    const result = importLegacyConversations(userId, items);
    return res.json(result);
  } catch (error) {
    console.error("Error importing legacy conversations:", error);
    return res.status(500).json({ error: "Failed to import conversations" });
  }
});

router.get("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const beforeSeqRaw = getQueryString(req.query.beforeSeq);
    const limitRaw = getQueryString(req.query.limit);

    const detail = getConversation(userId, id, {
      beforeSeq: beforeSeqRaw ? parseInt(beforeSeqRaw, 10) : undefined,
      limit: limitRaw ? parseInt(limitRaw, 10) : undefined,
    });

    if (!detail) {
      return res.status(404).json({ error: "Conversation not found" });
    }
    return res.json(detail);
  } catch (error) {
    console.error("Error fetching conversation:", error);
    return res.status(500).json({ error: "Failed to load conversation" });
  }
});

router.patch("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const { title, customTitle, model, profileId, archived, pinned } =
      req.body || {};

    const updated = updateConversation(userId, id, {
      title: typeof title === "string" ? title : undefined,
      customTitle:
        typeof customTitle === "string" || customTitle === null
          ? customTitle
          : undefined,
      model: typeof model === "string" ? model : undefined,
      profileId: typeof profileId === "string" ? profileId : undefined,
      archived: typeof archived === "boolean" ? archived : undefined,
      pinned: typeof pinned === "boolean" ? pinned : undefined,
    });

    if (!updated) {
      return res.status(404).json({ error: "Conversation not found" });
    }
    return res.json(updated);
  } catch (error) {
    console.error("Error updating conversation:", error);
    return res.status(500).json({ error: "Failed to update conversation" });
  }
});

router.put(
  "/:id/messages",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const id = getParamString(req.params.id);
      const { messages, context, title, model, estimatedTokens } =
        req.body || {};

      if (!Array.isArray(messages)) {
        return res.status(400).json({ error: "'messages' array is required" });
      }

      const updated = syncConversationMessages(userId, id, {
        messages,
        context: Array.isArray(context) ? context : undefined,
        title: typeof title === "string" ? title : undefined,
        model: typeof model === "string" ? model : undefined,
        estimatedTokens:
          typeof estimatedTokens === "number" ? estimatedTokens : undefined,
      });

      if (!updated) {
        return res.status(404).json({ error: "Conversation not found" });
      }
      return res.json(updated);
    } catch (error) {
      console.error("Error syncing conversation messages:", error);
      return res
        .status(500)
        .json({ error: "Failed to persist conversation messages" });
    }
  },
);

router.post(
  "/:id/fork",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const id = getParamString(req.params.id);
      const index =
        typeof req.body?.index === "number" ? req.body.index : Number.MAX_SAFE_INTEGER;

      const forked = forkConversation(userId, id, index);
      if (!forked) {
        return res.status(404).json({ error: "Conversation not found" });
      }
      return res.status(201).json(forked);
    } catch (error) {
      console.error("Error forking conversation:", error);
      return res.status(500).json({ error: "Failed to fork conversation" });
    }
  },
);

router.post(
  "/:id/revert",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const id = getParamString(req.params.id);
      const index = typeof req.body?.index === "number" ? req.body.index : 0;

      const reverted = revertConversation(userId, id, index);
      if (!reverted) {
        return res.status(404).json({ error: "Conversation not found" });
      }
      return res.json(reverted);
    } catch (error) {
      console.error("Error reverting conversation:", error);
      return res.status(500).json({ error: "Failed to revert conversation" });
    }
  },
);

router.delete(
  "/:id",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const id = getParamString(req.params.id);
      const purgeCache = getQueryString(req.query.purgeCache) === "true";
      const keyId = getQueryString(req.query.keyId);

      const existing = purgeCache ? getConversation(userId, id, { limit: 1 }) : null;
      const result = deleteConversationPermanently(userId, id);
      if (!result.deleted) {
        return res.status(404).json({ error: "Conversation not found" });
      }

      if (purgeCache && existing?.conversation.model && keyId) {
        const flexInst = findFlexInstanceForModel(existing.conversation.model);
        if (flexInst) {
          purgeFlexCache(flexInst.id, {
            all: false,
            sessionId: `${keyId}:${id}`,
          }).catch(() => {});
        }
      }

      return res.json({
        deleted: true,
        deletedMediaCount: result.deletedMediaCount,
      });
    } catch (error) {
      console.error("Error deleting conversation:", error);
      return res.status(500).json({ error: "Failed to delete conversation" });
    }
  },
);

export default router;
